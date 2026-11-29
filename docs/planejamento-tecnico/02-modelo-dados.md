# RPG Desk — 02. Modelagem de Dados (SQLite WAL / Servidor Local)

Este documento define o modelo relacional, as regras de visibilidade, o motor de fichas dinâmicas, a gestão de identidade local (IAM) e a representação temporal para o **RPG Desk** operando sobre **SQLite (modo WAL + Memory-Mapped I/O em RAM)** gerenciado pelo **Servidor Local Node.js/TypeScript**.

---

## 1. Premissas e Decisões Estruturais

1. **Identidade 100% Local, Bootstrap `super_admin` e IAM:** Contas armazenadas localmente na tabela `users` / `profiles` (credenciais locais com hash criptográfico `scrypt`/`argon2`, sem provedores OAuth externos e sem dependência de internet). No primeiro boot do servidor, o assistente local cria a conta inicial `super_admin`. Qualquer auto-cadastro subsequente na rede Wi-Fi inicia obrigatoriamente como usuário comum (`platform_role = 'user'`), com acesso completo às funcionalidades gerais (criar campanhas, participar de mesas). Promoções para `admin` ocorrem **apenas mediante solicitação formal e aprovação de um `super_admin`**.
2. **Governança da Campanha (Dono vs. Mestre — Anti-Trapaça):** Quem cria uma campanha é seu **Dono (`owner_id`)**, mas pode indicar outros participantes como **Mestre (`gm`)** e atuar apenas como **Jogador (`player`)**. O `owner_id` **não concede acesso** a segredos `gm_only`, e um dono que seja jogador **não pode se autopromover a Mestre** nem injetar um Mestre sem consentimento. Qualquer entrada ou mudança para `gm`/`co_gm` exige aprovação explícita conforme regras de consentimento e gera trilha auditável visível à mesa.
3. **Tempo de Jogo Canônico (`in_game_tick`):** O relógio da aventura armazena o tempo decorrido como um inteiro único de 64 bits em **segundos de jogo** (`INTEGER` no SQLite / `BIGINT`).
   - *Combate:* +6s (ou +10s) por rodada.
   - *Exploração / Masmorra:* +600s (10 min) por turno.
   - *Cidade / Social:* +3600s (1 hora) por turno.
   - *Viagem / Acampamento:* +86400s (1 dia) ou +604800s (1 semana).
   - **Vantagem:** Durações de tochas, magias, vínculos temporários e decaimento de *Lembranças* funcionam com matemática simples (`expires_at_tick - current_tick`), mesmo que o Mestre alterne a escala do relógio a qualquer momento.
4. **Motor de Visibilidade Uniforme:** Entidades visíveis aos jogadores usam o padrão `visibility_scope` (`'gm_only' | 'public' | 'restricted'`) combinado com `entity_visibility_grants` para acesso seletivo por jogador.
5. **Sigilo Real no Servidor (Anti-Metagaming):** Dados privados do Mestre ou o texto original de *Lembranças* já degradadas **nunca vazam** nas respostas JSON da API HTTP ou eventos WebSocket para clientes de jogadores. Toda leitura passa pelos guardas de domínio no servidor Node.js (`canViewEntity`, `isCampaignGm`) e por serviços dedicados que mascaram conteúdos degradados antes da serialização.
6. **Alta Performance em Memória (`WAL` + `mmap`):** O banco roda embarcado no processo do servidor com `PRAGMA journal_mode = WAL`, `PRAGMA synchronous = NORMAL`, `PRAGMA foreign_keys = ON` e `PRAGMA mmap_size` alocado em RAM, garantindo transações atômicas ACID (`db.transaction`) em microssegundos e zero consumo de CPU quando ocioso.

---

## 2. Visão Geral dos Relacionamentos (ER)

```mermaid
erDiagram
    PROFILES ||--o{ IAM_ROLE_REQUESTS : "solicita"
    PROFILES ||--o{ CAMPAIGN_MEMBERS : "participa"
    CAMPAIGNS ||--o{ CAMPAIGN_MEMBERS : "tem"
    CAMPAIGNS ||--o{ CAMPAIGN_INVITES : "emite"
    CAMPAIGNS ||--o{ CAMPAIGN_ROLE_REQUESTS : "regula"
    CAMPAIGNS ||--o{ ADVENTURES : "agrupa"
    RULE_TEMPLATES ||--o{ TEMPLATE_FIELDS : "define"
    ADVENTURES ||--o{ ADVENTURE_SHEET_FIELDS : "instancia"
    ADVENTURES ||--o{ SESSIONS : "contem"
    ADVENTURES ||--o{ CREATURES : "possui"
    CREATURES ||--o{ CREATURE_FIELD_VALUES : "preenche"
    ADVENTURE_SHEET_FIELDS ||--o{ CREATURE_FIELD_VALUES : "tipa"
    CREATURES ||--o{ CREATURE_LINKS : "vincula"
    CREATURES ||--o{ ITEMS : "carrega"
    ADVENTURES ||--o{ ITEMS : "registra"
    ITEMS ||--o{ ITEM_HISTORY : "rastreia"
    CREATURES ||--o{ MEMORIES : "recorda"
    ADVENTURES ||--o{ MAPS : "mapeia"
    MAPS ||--o{ MAP_PINS : "marca"
    MAPS ||--o{ MAP_CELL_OVERRIDES : "ajusta"
    MAPS ||--o{ MAP_TOKENS : "posiciona"
    CREATURES ||--o{ MAP_TOKENS : "representa"
    ADVENTURES ||--o{ ENVIRONMENT_STATES : "ambienta"
    ENVIRONMENT_STATES ||--o{ ACTIVE_EFFECTS : "impoe"
    MODIFIER_PRESETS ||--o{ ENVIRONMENT_STATES : "parametriza"
    ADVENTURES ||--o{ ACTIVE_EFFECTS : "controla"
    CREATURES ||--o{ TURN_LOCKS : "bloqueia"
    ADVENTURES ||--o{ TURN_SUMMARIES : "resume"
    ADVENTURES ||--o{ INTERACTIONS : "conduz"
    INTERACTIONS ||--o{ INTERACTION_MESSAGES : "registra"
    SESSIONS ||--o{ SESSION_LOGS : "narra"
    ADVENTURES ||--o{ MURAL_POSTS : "exibe"
```

---

## 3. Domínios e Tabelas

### 3.1. IAM Local, Solicitações de Papel e Administração da Plataforma

| Tabela | Propósito | Colunas Principais |
| :--- | :--- | :--- |
| **`profiles`** | Extensão de `auth.users` com dados de perfil e papel global na plataforma. | `id` (PK/FK `auth.users`), `username` (unique), `display_name`, `avatar_url`, `platform_role` (`'super_admin' \| 'admin' \| 'user'`), `status` (`'active' \| 'suspended' \| 'pending'`), `must_change_password` (bool), `created_at`, `updated_at` |
| **`iam_role_requests`** | Solicitações de promoção de papel na plataforma (`user` -> `admin`), aprovadas apenas por `super_admin`. | `id` (PK), `requester_id` (FK `profiles`), `requested_role` (`'admin'`), `justification` (text), `status` (`'pending' \| 'approved' \| 'rejected'`), `reviewed_by` (FK `profiles` nullable), `review_notes` (text nullable), `created_at`, `reviewed_at` |
| **`iam_audit_logs`** | Trilha de auditoria das ações administrativas do painel IAM. | `id` (PK), `actor_id` (FK `profiles`), `action` (text), `target_user_id` (FK `profiles`), `metadata` (jsonb), `created_at` |

> **Regras de IAM da Plataforma:**
> - **Auto-cadastro seguro:** Todo novo cadastro local nasce obrigatoriamente com `platform_role = 'user'` (garantido por trigger no `auth.users` que ignora qualquer `role` enviado pelo cliente).
> - **Promoção controlada:** Somente um `super_admin` pode aprovar uma `iam_role_requests` e elevar um usuário para `admin` (via Edge Function com `service_role`).
> - **Painel IAM:** Usuários com `platform_role IN ('super_admin', 'admin')` acessam o painel para gerenciar usuários (suspender, reativar, resetar senha); ações sobre outros admins ou aprovações de papel ficam restritas ao `super_admin`. Usuários suspensos (`status = 'suspended'`) são bloqueados imediatamente nas políticas RLS.

---

### 3.2. Campanha, Governança com Consentimento, Aventuras, Sessões e Relógio

| Tabela | Propósito | Colunas Principais |
| :--- | :--- | :--- |
| **`campaigns`** | Guarda-chuva do universo/grupo de jogo. | `id` (PK), `name`, `description`, `system_name`, `lore_notes`, `cover_image_url`, `owner_id` (FK `profiles`), `created_at` |
| **`campaign_members`** | Vínculo dos usuários à campanha e papel na mesa. | `id` (PK), `campaign_id` (FK), `user_id` (FK `profiles`), `role` (`'gm' \| 'co_gm' \| 'player'`), `status` (`'active' \| 'left' \| 'removed'`), `joined_at`, `left_at` — `UNIQUE(campaign_id, user_id)` |
| **`campaign_invites`** | Convites para entrar na campanha com papel proposto e fluxo de consentimento. | `id` (PK), `campaign_id` (FK), `token` (unique), `invited_email` (nullable), `invited_user_id` (FK nullable), `proposed_role` (`'gm' \| 'co_gm' \| 'player'`), `created_by` (FK `profiles`), `approved_by_gm_id` (FK `profiles` nullable), `status` (`'pending_gm_approval' \| 'pending_invitee' \| 'accepted' \| 'rejected' \| 'revoked'`), `expires_at`, `created_at` |
| **`campaign_role_requests`** | Solicitações de mudança de papel na mesa (ex.: entrada/promoção para `gm`/`co_gm` ou transferência de Mestre). | `id` (PK), `campaign_id` (FK), `target_user_id` (FK `profiles`), `requested_role` (`'gm' \| 'co_gm' \| 'player'`), `requested_by` (FK `profiles`), `requires_gm_approval` (bool), `requires_owner_approval` (bool), `gm_approved_by` (FK nullable), `owner_approved_by` (FK nullable), `target_accepted` (bool), `status` (`'pending' \| 'approved' \| 'rejected' \| 'cancelled'`), `created_at` |
| **`campaign_membership_audit`** | Registro transparente visível a todos os membros sobre entradas, saídas e trocas de papel. | `id` (PK), `campaign_id` (FK), `actor_id` (FK `profiles`), `target_user_id` (FK `profiles`), `event_type` (`'invited' \| 'joined' \| 'left' \| 'role_changed'`), `old_role`, `new_role`, `created_at` |
| **`adventures`** | Arcos independentes dentro da campanha; mantém o relógio da aventura. | `id` (PK), `campaign_id` (FK), `name`, `description`, `status` (`'active' \| 'paused' \| 'archived'`), `source_template_id` (FK nullable), `current_tick` (bigint, default `0`), `clock_scale` (`'combat_seconds' \| 'exploration_minutes' \| 'social_hours' \| 'travel_days'`), `seconds_per_step` (int, ex: `6`, `600`, `3600`, `86400`), `created_at` |
| **`sessions`** | Recorte de cada dia/encontro de jogo. | `id` (PK), `adventure_id` (FK), `session_number` (int), `title`, `status` (`'planned' \| 'live' \| 'ended'`), `in_game_start_tick` (bigint), `in_game_end_tick` (bigint), `chronicle_summary` (text), `started_at`, `ended_at` |

> **Regra Anti-Trapaça (Dono vs. Mestre):**
> 1. **Setup inicial:** Ao criar a campanha, o `owner_id` escolhe quem será `gm` e quem será `player` (podendo se colocar como `player`).
> 2. **Bloqueio de autopromoção:** O `owner_id` que atua como `player` **não** pode editar `campaign_members.role` diretamente nem criar um convite `gm`/`co_gm` ativo sem consentimento.
> 3. **Consentimento obrigatório:**
>    - Convites para `player`: podem ser emitidos pelo `owner_id` ou por um `gm` ativo, e dependem do aceite do convidado.
>    - Convites ou promoções para `gm` / `co_gm`: se já existe um `gm` ativo na campanha, exigem aprovação explícita do `gm` ativo **+** aceite do convidado (e ciência do `owner_id` se configurável). Se a campanha ficou temporariamente sem nenhum `gm` ativo (por saída do Mestre anterior), a nomeação de um novo `gm` requer consentimento registrado (aprovação do `owner_id` + aceite do novo Mestre + aprovação/ciência dos jogadores ativos ou registro público obrigatório em `campaign_membership_audit` notificando toda a mesa).
> 4. **Isolamento RLS:** Nenhuma política RLS de leitura de conteúdo secreto (`gm_only`, fichas de NPCs, notas do Mestre, mapa completo) consulta `campaigns.owner_id` — apenas `campaign_members.role IN ('gm', 'co_gm') AND status = 'active'`.

---

### 3.3. Motor de Templates Editáveis e Fichas Dinâmicas

Ao criar uma aventura, os campos de `template_fields` são **copiados** para `adventure_sheet_fields`. A partir desse momento, o Mestre pode criar, renomear, reordenar ou alterar fórmulas ao vivo sem afetar outras aventuras ou o template original.

| Tabela | Propósito | Colunas Principais |
| :--- | :--- | :--- |
| **`rule_templates`** | Biblioteca de moldes (ex.: preset *Old Dragon* ou templates criados pelo usuário). | `id` (PK), `campaign_id` (FK nullable — `NULL` indica preset global do sistema), `name`, `description`, `is_system_preset` (bool), `created_by` (FK `profiles`) |
| **`template_fields`** | Definição dos campos de um molde na biblioteca. | `id` (PK), `template_id` (FK), `section` (text), `field_key` (text), `label` (text), `field_type` (`'number' \| 'resource_bar' \| 'text' \| 'list' \| 'formula'`), `formula_expr` (text nullable), `default_value` (jsonb), `config` (jsonb), `display_order` (int) |
| **`adventure_sheet_fields`** | Instância editável dos campos de ficha da aventura. | `id` (PK), `adventure_id` (FK), `section` (text), `field_key` (text), `label` (text), `field_type` (`'number' \| 'resource_bar' \| 'text' \| 'list' \| 'formula'`), `formula_expr` (text nullable), `default_value` (jsonb), `config` (jsonb — ex: unidade, min/max, cor da barra), `is_movement_stat` (bool), `is_hp_stat` (bool), `visibility_scope` (`'gm_only' \| 'public'`), `display_order` (int) — `UNIQUE(adventure_id, field_key)` |

#### Estruturas de `default_value` / `value_json` por `field_type`:
- `number`: `{"value": 14}`
- `resource_bar`: `{"current": 12, "max": 12}`
- `text`: `{"text": "Guerreiro"}`
- `list`: `{"items": ["Visão no Escuro", "Falar Idiomas"]}`
- `formula`: `{"cached_value": 2}` (recalculado no cliente e validado/persistido quando dependências mudam; ex. `formula_expr`: `"floor((for - 10) / 2)"`)

---

### 3.4. Entidade Única de Criatura e Vínculos (PCs, NPCs, Bestiário, Pets/Montarias)

| Tabela | Propósito | Colunas Principais |
| :--- | :--- | :--- |
| **`creatures`** | Entidade unificada para PCs, NPCs, monstros do bestiário, instâncias e companheiros. | `id` (PK), `adventure_id` (FK), `kind` (`'pc' \| 'npc' \| 'monster_template' \| 'monster_instance' \| 'companion'`), `source_creature_id` (FK `creatures` nullable — aponta para o molde no bestiário), `name`, `avatar_url`, `biography`, `size_category` (`'tiny' \| 'small' \| 'medium' \| 'large' \| 'huge' \| 'gargantuan'`), `senses` (jsonb — ex: `{"normal_cells": 12, "infravision_cells": 6}`), `owner_user_id` (FK `profiles` nullable), `controller_user_id` (FK `profiles` nullable — `NULL` = controlado pelo Mestre), `visibility_scope` (`'gm_only' \| 'public' \| 'restricted'`), `is_archived` (bool) |
| **`creature_field_values`** | Valores preenchidos de cada campo da ficha da criatura. | `id` (PK), `creature_id` (FK), `field_id` (FK `adventure_sheet_fields`), `value_json` (jsonb), `updated_at` — `UNIQUE(creature_id, field_id)` |
| **`creature_links`** | Vínculo entre criatura controladora e companheiro/montaria/criatura dominada. | `id` (PK), `adventure_id` (FK), `parent_creature_id` (FK `creatures`), `child_creature_id` (FK `creatures`), `link_type` (`'permanent' \| 'temporary'`), `previous_controller_user_id` (FK `profiles` nullable — permite ao Mestre retomar controle com 1 clique), `is_mounted` (bool), `effect_id` (FK `active_effects` nullable), `is_active` (bool), `created_at` |

> **Por que `creature_field_values` normalizado em vez de um JSONB único na criatura?**
> 1. **Zero conflito em edição simultânea:** Se o jogador altera `pv` enquanto o Mestre ajusta `for` ou adiciona um campo novo, não há condição de corrida sobrescrevendo o objeto inteiro da ficha.
> 2. **Realtime granular:** Apenas o campo alterado trafega via WebSocket.
> 3. **RLS por campo:** Campos marcados como `gm_only` (ex.: fraqueza oculta de um NPC) ficam invisíveis para jogadores no nível do banco.

---

### 3.5. Inventário, Contêineres e Ciclo de Vida de Itens

| Tabela | Propósito | Colunas Principais |
| :--- | :--- | :--- |
| **`items`** | Entidade rica de item com localização atual (contêiner) e propriedades mecânicas. | `id` (PK), `adventure_id` (FK), `name`, `description`, `image_url`, `quantity` (int, default `1`), `properties` (jsonb — peso/carga, dano, bônus CA, valor), `is_light_source` (bool), `light_config` (jsonb nullable — raio claro/penumbra, duração em ticks), `container_type` (`'creature' \| 'map_pin' \| 'lost_destroyed'`), `container_creature_id` (FK `creatures` nullable), `container_pin_id` (FK `map_pins` nullable), `lost_reason` (text nullable), `is_equipped` (bool), `visibility_scope` (`'gm_only' \| 'public' \| 'restricted'`), `created_by` (FK `profiles`), `created_at` |
| **`item_history`** | Histórico imutável de posse, trocas, quedas, roubos e destruição. | `id` (PK), `item_id` (FK), `adventure_id` (FK), `session_id` (FK nullable), `event_type` (`'created' \| 'transferred' \| 'dropped' \| 'picked_up' \| 'bought' \| 'sold' \| 'stolen' \| 'lost' \| 'destroyed'`), `from_container_type`, `from_entity_id`, `to_container_type`, `to_entity_id`, `actor_user_id` (FK `profiles`), `notes`, `in_game_tick` (bigint), `created_at` |

> **Constraint de Contêiner:** `CHECK` garantindo que:
> - `container_type = 'creature'` exige `container_creature_id IS NOT NULL` e `container_pin_id IS NULL`;
> - `container_type = 'map_pin'` exige `container_pin_id IS NOT NULL` e `container_creature_id IS NULL`;
> - `container_type = 'lost_destroyed'` exige ambos `NULL`.

---

### 3.6. Visibilidade Granular e "Lembranças com Esquecimento"

| Tabela | Propósito | Colunas Principais |
| :--- | :--- | :--- |
| **`entity_visibility_grants`** | Lista de permissões explícitas quando `visibility_scope = 'restricted'`. | `id` (PK), `adventure_id` (FK), `entity_type` (`'creature' \| 'item' \| 'map_pin' \| 'interaction' \| 'mural_post' \| 'session_log'`), `entity_id` (uuid), `user_id` (FK `profiles`), `granted_by` (FK `profiles`), `created_at` — `UNIQUE(entity_type, entity_id, user_id)` |
| **`memories`** | Registros na aba *Lembranças* da ficha (itens mostrados sem posse, itens perdidos, notas de diálogos). | `id` (PK), `adventure_id` (FK), `creature_id` (FK `creatures` — quem lembra), `source_type` (`'item_shared' \| 'item_lost' \| 'interaction' \| 'manual'`), `source_id` (uuid nullable), `title`, `original_content` (text), `original_image_url` (text nullable), `degraded_summary` (text nullable — resumo vago editável pelo Mestre), `decay_half_life_ticks` (bigint nullable — `NULL` = nunca esquece), `created_at_tick` (bigint), `last_refreshed_tick` (bigint), `manual_fidelity_override` (int nullable, 0..100), `created_at` |

#### Mecânica Técnica de Decaimento (Anti-Vazamento + Visão Dupla do Mestre):
- A fidelidade atual $F \in [0, 100]$ é calculada no servidor (função SQL `compute_memory_fidelity(memory, current_tick)`) a partir de `current_tick - last_refreshed_tick` e `decay_half_life_ticks` (ou `manual_fidelity_override`, se definido).
- **Retorno da RPC `get_creature_memories(creature_id)` por papel:**
  - **Para Jogadores:** retorna apenas a visão degradada calculada no servidor (`player_rendered_content`, `player_image_url` / `image_blur_level`, `fidelity_pct`), **omitindo** `original_content` e `degraded_summary` bruto quando não aplicável para evitar vazamento no payload JSON.
    - $F \ge 80\%$: conteúdo e imagem completos.
    - $40\% \le F < 80\%$: `original_content` com trechos mascarados deterministicamente (`[...trecho borrado...]`) e sinalizador de *blur* na imagem.
    - $F < 40\%$: retorna `degraded_summary` (ou resumo genérico truncado), sem `original_content` nem imagem nítida.
  - **Para o Mestre (`is_campaign_gm = true`):** retorna **ambas as visões** no mesmo registro (`original_content`, `original_image_url` **e** `player_rendered_content`, `fidelity_pct`, `image_blur_level`), permitindo que a interface do Mestre exiba a lembrança íntegra e ofereça um ícone/alternador rápido (*"Ver como o Jogador vê agora"*).
- **Recarga:** Quando o dono do item o mostra novamente (`refresh_memory` RPC), `last_refreshed_tick` é atualizado para `adventure.current_tick`, restaurando $F = 100\%$.

---

### 3.7. Gerenciamento de Interações (Diálogos com NPCs e Trocas)

| Tabela | Propósito | Colunas Principais |
| :--- | :--- | :--- |
| **`interactions`** | Canal estruturado de diálogo entre Mestre (como NPCs), jogadores ou grupo. | `id` (PK), `adventure_id` (FK), `session_id` (FK nullable), `title`, `status` (`'active' \| 'closed'`), `visibility_scope` (`'gm_only' \| 'public' \| 'restricted'`), `created_at` |
| **`interaction_participants`** | Quem participa da interação (PCs, NPCs ou usuários). | `id` (PK), `interaction_id` (FK), `creature_id` (FK `creatures` nullable), `user_id` (FK `profiles` nullable) |
| **`interaction_messages`** | Falas, ações de troca/comércio e marcadores de lembrança. | `id` (PK), `interaction_id` (FK), `sender_user_id` (FK `profiles`), `impersonated_creature_id` (FK `creatures` nullable — NPC falante), `message_type` (`'dialogue' \| 'trade' \| 'memory_saved' \| 'system'`), `content` (text), `trade_payload` (jsonb nullable — item_ids, moedas, direção), `in_game_tick` (bigint), `created_at` |

> **Atomicidade de Trocas:** Uma função RPC `execute_interaction_trade(...)` executa em uma única transação: valida a posse do item/moedas, atualiza `items.container_*`, insere em `item_history`, registra a mensagem `message_type = 'trade'` na interação e, se solicitado, cria uma `memory` para quem entregou o item.

---

### 3.8. Mapas Multi-Perspectiva (Macro, Tático e Grid Editável)

| Tabela | Propósito | Colunas Principais |
| :--- | :--- | :--- |
| **`maps`** | Mapas Macro (continente/região) e Táticos (masmorra/combate) com calibração de grid. | `id` (PK), `adventure_id` (FK), `name`, `map_type` (`'macro' \| 'tactical'`), `image_url`, `width_px` (int), `height_px` (int), `grid_size_px` (numeric nullable), `grid_offset_x_px` (numeric, default `0`), `grid_offset_y_px` (numeric, default `0`), `grid_cols` (int nullable), `grid_rows` (int nullable), `grid_style` (jsonb — cor, opacidade, visibilidade), `meters_per_cell` (numeric, default `1.5`), `occupation_mode` (`'blocked' \| 'free'`), `ambient_light` (`'bright' \| 'dim' \| 'dark'`), `is_active_scene` (bool), `visibility_scope` (`'gm_only' \| 'public' \| 'restricted'`) |
| **`map_cell_overrides`** | Edição esparsa de células do grid (paredes sólidas, áreas bloqueadas e células com estado ambiental). | `id` (PK), `map_id` (FK), `cell_x` (int), `cell_y` (int), `is_blocked` (bool — impede movimento de jogadores, ex: paredes de castelo), `blocks_light` (bool), `environment_state_id` (FK `environment_states` nullable), `notes` (text nullable) — `UNIQUE(map_id, cell_x, cell_y)` |
| **`map_pins`** | Marcadores no mapa (cidades, masmorras, baús de loot). | `id` (PK), `map_id` (FK), `title`, `description`, `pin_type` (`'location' \| 'loot_container' \| 'note' \| 'portal'`), `x_pct` (numeric), `y_pct` (numeric), `icon`, `color`, `linked_map_id` (FK `maps` nullable), `visibility_scope` (`'gm_only' \| 'public' \| 'restricted'`) |
| **`map_macro_knowledge`** | Camada individual de exploração no Mapa Macro (polígonos/círculos revelados por jogador). | `id` (PK), `map_id` (FK), `user_id` (FK `profiles`), `revealed_shapes` (jsonb — array de regiões reveladas), `updated_at` — `UNIQUE(map_id, user_id)` |
| **`map_tokens`** | Tokens posicionados em um mapa tático. | `id` (PK), `map_id` (FK), `creature_id` (FK `creatures`), `x_cell` (numeric — permite sub-quadrante ex: `4.25`), `y_cell` (numeric), `size_footprint` (numeric — `0.5` pequeno/pet, `1` médio, `2` grande, `3` enorme), `mounted_on_token_id` (FK `map_tokens` nullable), `is_hidden` (bool), `elevation` (int, default `0`) |
| **`map_walls`** | Segmentos finos bloqueadores de linha de visão, luz e/ou movimento (paredes e portas). | `id` (PK), `map_id` (FK), `x1` (numeric), `y1` (numeric), `x2` (numeric), `y2` (numeric), `blocks_light` (bool), `blocks_movement` (bool), `is_door` (bool), `is_open` (bool) |
| **`map_light_sources`** | Fontes de luz (tochas, lanternas, magias) fixas ou carregadas por tokens. | `id` (PK), `map_id` (FK), `attached_token_id` (FK `map_tokens` nullable), `attached_item_id` (FK `items` nullable), `x_cell` (numeric nullable), `y_cell` (numeric nullable), `bright_radius_cells` (numeric), `dim_radius_cells` (numeric), `color` (text), `effect_id` (FK `active_effects` nullable), `is_active` (bool) |
| **`map_explored_cells`** | **Memória Espacial** por jogador no mapa tático (células já vistas antes, hoje fora da luz). | `id` (PK), `map_id` (FK), `user_id` (FK `profiles`), `explored_cells` (jsonb ou array compacto `int[]` de índices `y * grid_cols + x`), `updated_at` — `UNIQUE(map_id, user_id)` |

---

### 3.9. Climas, Estados de Ambiente, Buffs/Debuffs, Turnos e Efeitos

| Tabela | Propósito | Colunas Principais |
| :--- | :--- | :--- |
| **`modifier_presets`** | Catálogo pré-definido e editável pelo Mestre de climas, terrenos, buffs e debuffs. | `id` (PK), `adventure_id` (FK nullable — `NULL` = preset global), `name`, `category` (`'weather' \| 'terrain' \| 'buff' \| 'debuff' \| 'status'`), `description`, `default_stat_modifiers` (jsonb — ex: `[{"field_key":"mov","op":"add","value":-3}]`), `default_action_modifiers` (jsonb — por tipo de ação: `combat`, `movement`, `investigation`, `interaction`, `perception`), `is_system_preset` (bool), `created_by` (FK `profiles` nullable) |
| **`environment_states`** | Clima atual da aventura ou estado ambiental de um mapa/zona (ex.: Nevasca, Terreno Sagrado, Caminho Gelado). | `id` (PK), `adventure_id` (FK), `map_id` (FK `maps` nullable — `NULL` = clima global da aventura), `preset_id` (FK `modifier_presets` nullable), `name`, `category` (`'weather' \| 'terrain' \| 'ambient'`), `description`, `default_stat_modifiers` (jsonb), `default_action_modifiers` (jsonb), `is_mandatory` (bool — aplica o efeito obrigatoriamente às criaturas expostas), `is_active` (bool), `visibility_scope` (`'gm_only' \| 'public' \| 'restricted'`) |
| **`active_effects`** | Efeitos ativos em criaturas, vínculos, luzes ou itens — com modificadores editáveis individualmente por criatura e duração ligada ao relógio. | `id` (PK), `adventure_id` (FK), `name`, `description`, `category` (`'weather' \| 'terrain' \| 'buff' \| 'debuff' \| 'condition' \| 'light' \| 'control'`), `target_type` (`'creature' \| 'creature_link' \| 'map_light' \| 'item'`), `target_id` (uuid), `source_environment_id` (FK `environment_states` nullable), `preset_id` (FK `modifier_presets` nullable), `stat_modifiers` (jsonb — **cópia editável por criatura**), `action_modifiers` (jsonb — **modificadores por categoria de ação, editáveis por criatura**), `duration_type` (`'finite' \| 'unlimited'`), `duration_ticks` (bigint nullable), `started_at_tick` (bigint), `expires_at_tick` (bigint nullable), `status` (`'active' \| 'expired' \| 'removed_manually'`), `ended_reason` (text nullable), `visibility_scope` (`'gm_only' \| 'public' \| 'restricted'`), `created_at` |
| **`turn_trackers`** | Rastreador de iniciativa/turnos ativo na aventura ou combate. | `id` (PK), `adventure_id` (FK), `session_id` (FK nullable), `map_id` (FK nullable), `round_number` (int, default `1`), `current_turn_index` (int, default `0`), `is_active` (bool) |
| **`turn_participants`** | Ordem de iniciativa dos tokens/criaturas no rastreador. | `id` (PK), `tracker_id` (FK), `creature_id` (FK `creatures`), `initiative_score` (numeric), `sort_order` (int), `has_acted` (bool) |
| **`turn_locks`** | Bloqueios de turno / ações prolongadas (ex.: explorar sala por X turnos com retorno retido até concluir). | `id` (PK), `adventure_id` (FK), `creature_id` (FK `creatures`), `title` (text), `player_visible_status` (text — ex: *"Explorando ala leste..."*), `gm_notes` (text nullable — sigiloso), `pending_outcome_text` (text nullable — retorno entregue apenas ao finalizar), `total_turns` (int), `completed_turns` (int, default `0`), `bound_clock_scale` (text nullable — opcional: escala que conta o progresso), `locks_map_movement` (bool, default `true`), `locks_actions` (bool, default `true`), `status` (`'active' \| 'ready_to_reveal' \| 'completed' \| 'cancelled'`), `outcome_revealed` (bool, default `false`), `created_by` (FK `profiles`), `created_at`, `completed_at` |
| **`turn_summaries`** | Snapshot histórico de cada virada de turno (1 passo ou lote de N turnos) para conferência do Mestre. | `id` (PK), `adventure_id` (FK), `session_id` (FK nullable), `steps_advanced` (int), `from_tick` (bigint), `to_tick` (bigint), `clock_scale` (text), `summary_payload` (jsonb — alterações em fichas/itens no turno, efeitos/luzes expirados, lembranças degradadas, bloqueios concluídos), `gm_narrative_note` (text nullable), `confirmed_by` (FK `profiles`), `created_at` |

> **Regra de Ambiente Obrigatório com Adaptação Individual:**
> Quando um `environment_state` com `is_mandatory = true` (ex.: *Caminho Gelado*) é ativado para a cena ou zona do mapa, o sistema gera automaticamente um `active_effect` correspondente para cada criatura exposta (PCs e NPCs), copiando os `default_stat_modifiers` e `default_action_modifiers`. Em seguida, o Mestre pode **editar livremente** os modificadores de cada criatura (ex.: reduzir ou anular a penalidade de frio de um personagem agasalhado/resistente, ou aplicar penalidade maior em outro), e esses valores passam a compor automaticamente os atributos efetivos e os testes por categoria de ação (`combat`, `movement`, `investigation`, `interaction`, etc.).

---

### 3.10. Ações Personalizadas, Rolador Híbrido (Físico/Digital), Crônica e Mural

| Tabela | Propósito | Colunas Principais |
| :--- | :--- | :--- |
| **`custom_actions`** | Ações de rolagem salvas na ficha ou aventura, classificadas por tipo para aplicar buffs/debuffs automaticamente. | `id` (PK), `adventure_id` (FK), `creature_id` (FK `creatures` nullable — `NULL` = ação geral da aventura), `name`, `action_category` (`'combat' \| 'movement' \| 'investigation' \| 'interaction' \| 'perception' \| 'general'`), `prompt_description`, `dice_formula` (text — ex: `1d20 + @for`), `random_table` (jsonb nullable — faixas `[min, max, resultado]`), `created_by` (FK `profiles`) |
| **`roll_requests`** | Pedidos de rolagem improvisados pelo Mestre ao vivo para jogadores específicos. | `id` (PK), `adventure_id` (FK), `session_id` (FK nullable), `target_user_id` (FK `profiles`), `target_creature_id` (FK `creatures` nullable), `action_id` (FK `custom_actions` nullable), `action_category` (`'combat' \| 'movement' \| 'investigation' \| 'interaction' \| 'perception' \| 'general'`), `prompt_text` (text), `dice_formula` (text), `random_table` (jsonb nullable), `status` (`'pending' \| 'completed' \| 'cancelled'`), `created_at` |
| **`session_logs`** | Feed separado por canal: **"Descrição do Momento"** (`narrative`), dados (`dice_log`) e sistema (`system`). | `id` (PK), `adventure_id` (FK), `session_id` (FK), `channel` (`'narrative' \| 'dice_log' \| 'system'`), `author_user_id` (FK `profiles`), `creature_id` (FK `creatures` nullable), `content` (text), `payload` (jsonb nullable — inclui `roll_source: 'physical' \| 'digital'`, dados individuais, modificadores de ficha + ambiente aplicados, tabela sorteada), `in_game_tick` (bigint), `visibility_scope` (`'gm_only' \| 'public' \| 'restricted'`), `created_at` |
| **`mural_posts`** | Mural da Aventura: galeria de cenas, itens compartilhados e Alinhamentos / Regras da Casa fixos. | `id` (PK), `adventure_id` (FK), `post_type` (`'scene_image' \| 'shared_item' \| 'house_rule' \| 'announcement'`), `title`, `content`, `image_url` (text nullable), `linked_item_id` (FK `items` nullable), `is_pinned` (bool), `visibility_scope` (`'gm_only' \| 'public' \| 'restricted'`), `author_user_id` (FK `profiles`), `created_at` |

---

## 4. Guardas de Autorização no Servidor, Transações e Performance

1. **Guardas de Domínio no Servidor (executados em toda rota HTTP e canal Socket.IO):**
   - `isPlatformAdmin(uid)`: verifica `profiles.platform_role IN ('super_admin', 'admin') AND status = 'active'`.
   - `isSuperAdmin(uid)`: verifica `profiles.platform_role = 'super_admin' AND status = 'active'`.
   - `isCampaignGm(campaignId, uid)`: verifica se o usuário possui `campaign_members.role IN ('gm', 'co_gm') AND status = 'active'` (nunca usa `campaigns.owner_id`).
   - `isCampaignMember(campaignId, uid)`: verifica participação ativa na campanha (`status = 'active'`).
   - `canViewEntity(adventureId, entityType, entityId, scope, uid)`:
     - Retorna `true` se `isCampaignGm(...)`;
     - Se `scope = 'public'`, retorna `isCampaignMember(...)`;
     - Se `scope = 'restricted'`, verifica existência em `entity_visibility_grants`;
     - Se `scope = 'gm_only'`, retorna `false`.
2. **Índices Obrigatórios no SQLite:**
   - `entity_visibility_grants(entity_type, entity_id, user_id)`
   - `creature_field_values(creature_id, field_id)`
   - `items(adventure_id, container_type, container_creature_id)`
   - `active_effects(adventure_id, status, expires_at_tick)`
   - `session_logs(session_id, channel, created_at DESC)`
3. **Avanço do Relógio e Conferência de Turno em 2 Etapas (`previewClockAdvance` -> `confirmClockAdvance`):**
   - **`previewClockAdvance(adventureId, stepsCount)`:** Simula o avanço de `1` ou `N` turnos sem gravar nada, retornando para a janela de conferência: alterações ocorridas no turno atual (fichas, itens, interações), efeitos/luzes/vínculos que vão expirar, *Lembranças* que mudarão de faixa e `turn_locks` que atingirão `total_turns`.
   - **`confirmClockAdvance(adventureId, stepsCount, lockResolutions, gmNote)`:** Executa em `db.transaction(...)` atômica:
     - Atualiza `adventures.current_tick`;
     - Marca `active_effects` expirados e desativa `map_light_sources` / `creature_links` temporários;
     - Incrementa `completed_turns` dos `turn_locks` ativos (marcando como `ready_to_reveal` ou `completed` com entrega do retorno ao jogador quando autorizado pelo Mestre);
     - Persiste o snapshot em `turn_summaries`, grava no `session_logs (channel = 'system')` e emite o evento via Socket.IO respeitando a visibilidade de cada cliente conectado.
4. **Sigilo de Bloqueios de Turno (`turn_locks`):** Assim como em `memories`, jogadores recebem apenas a projeção sanitizada (`getCreatureTurnLocks(creatureId, viewerUid)`) que omite `gm_notes` e `pending_outcome_text` enquanto `outcome_revealed = false`. O Mestre pode editar turnos, anotações ou cancelar o bloqueio a qualquer instante.

---

## 5. Exemplo Prático: Preset *Old Dragon* no Motor de Templates

Ao inicializar uma aventura com o preset **Old Dragon**, o sistema copia estes campos para `adventure_sheet_fields`:

| Seção | `field_key` | Label | `field_type` | `formula_expr` / `default_value` |
| :--- | :--- | :--- | :--- | :--- |
| Identidade | `raca` | Raça | `text` | `{"text": "Humano"}` |
| Identidade | `classe` | Classe | `text` | `{"text": "Guerreiro"}` |
| Identidade | `nivel` | Nível | `number` | `{"value": 1}` |
| Atributos | `for` | Força (FOR) | `number` | `{"value": 10}` |
| Atributos | `des` | Destreza (DES) | `number` | `{"value": 10}` |
| Atributos | `con` | Constituição (CON) | `number` | `{"value": 10}` |
| Atributos | `int` | Inteligência (INT) | `number` | `{"value": 10}` |
| Atributos | `sab` | Sabedoria (SAB) | `number` | `{"value": 10}` |
| Atributos | `car` | Carisma (CAR) | `number` | `{"value": 10}` |
| Combate | `pv` | Pontos de Vida (PV) | `resource_bar` | `{"current": 10, "max": 10}` (`is_hp_stat = true`) |
| Combate | `ca` | Classe de Armadura (CA) | `formula` | `10 + mod(des) + armadura_bonus` |
| Combate | `ba` | Base de Ataque (BA) | `number` | `{"value": 1}` |
| Combate | `jp` | Jogada de Proteção (JP) | `number` | `{"value": 15}` |
| Movimento | `mov` | Movimento (m) | `number` | `{"value": 9}` (`is_movement_stat = true`) |
| Carga | `moedas` | Moedas (PO) | `number` | `{"value": 0}` |
| Carga | `habilidades` | Habilidades e Talentos | `list` | `{"items": []}` |

> Como `adventure_sheet_fields` é editável ao vivo, se o grupo decidir criar uma regra da casa para *Sanidade* ou dividir *JP* em *JPC / JPD / JPS*, o Mestre adiciona ou edita os campos diretamente na aventura e todas as fichas passam a exibi-los imediatamente.

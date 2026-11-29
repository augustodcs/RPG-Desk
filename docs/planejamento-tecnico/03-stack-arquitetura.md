# RPG Desk — 03. Stack, Arquitetura de Serviço Local & Design System

Este documento define a stack tecnológica definitiva, o funcionamento como **serviço local no Windows 11 com Mini Console na Bandeja do Sistema**, a estratégia de aceleração por hardware (CPU Multi-Core, RAM e GPU), o modelo de sincronização via Wi-Fi local (LAN) e a Identidade Visual do **RPG Desk**.

---

## 1. Visão Geral da Arquitetura

```mermaid
flowchart LR
    subgraph Host["Laptop do Mestre (Windows 11)"]
        Tray["Electron Host + System Tray\n(Mini Console, QR Code LAN, Logs)"]
        subgraph Server["Servidor Node.js + Fastify"]
            API["REST API + Auth Sessão/JWT"]
            WS["Socket.IO (Salas por Usuário/Aventura)"]
            Workers["Worker Threads + sharp C++\n(Imagens Multi-Core & Backups)"]
            DB[("SQLite WAL + mmap RAM\n+ Pasta Mídia Local")]
        end
        Tray <-->|Controle IPC| Server
        API --> DB
        WS --> DB
        API --> Workers
        Workers --> DB
    end

    subgraph Clients["Navegadores na Mesma Rede Wi-Fi (LAN)"]
        GM["Navegador do Mestre (Desktop)\nPerfil Gráfico: Ultra GPU (WebGL2)"]
        Players["Celulares / Notebooks dos Jogadores\nPerfil Gráfico: Adaptativo / Econômico"]
    end

    GM <-->|HTTP + WebSocket LAN| Server
    Players <-->|HTTP + WebSocket LAN| Server
```

---

## 2. Stack Tecnológica Definitiva

### 2.1. Serviço Host Windows 11 & Bandeja do Sistema (`electron/`)
| Componente | Tecnologia | Papel no RPG Desk |
| :--- | :--- | :--- |
| **Shell de Serviço & Tray** | **Electron (Main Process + Tray API nativa)** | Mantém o servidor vivo em segundo plano no Windows 11, exibe ícone de estado na **Bandeja do Sistema** (tarefas em segundo plano) e gerencia inicialização/parada limpa. |
| **Mini Console de Status** | **Janela Compacta Sob Demanda** | Exibe status do serviço, IP da Wi-Fi + **QR Code instantâneo** para os jogadores, contagem de clientes conectados, logs em tempo real, atalho de Backup `.zip` e opção *"Iniciar com o Windows"*. Ao fechar no `X`, recolhe a janela sem interromper a mesa (liberando recursos gráficos até ser reaberto). |

### 2.2. Backend Local & Persistência (`src/server/`)
| Camada | Tecnologia | Motivo da Escolha & Otimização de Hardware |
| :--- | :--- | :--- |
| **Servidor HTTP & Estático** | **Node.js LTS + TypeScript + Fastify** | Altíssima vazão com baixíssimo overhead; serve tanto a API `/api/*` e mídias autenticadas quanto o bundle SPA do frontend na mesma porta LAN. |
| **Tempo Real Multiusuário** | **Socket.IO** | Salas isoladas por campanha/aventura e por `user_id` (garantindo que eventos `gm_only` jamais trafeguem para sockets de jogadores), reconexão automática em oscilações de Wi-Fi, *broadcast* de tokens e presença online. |
| **Banco de Dados Embarcado** | **SQLite (`better-sqlite3` + Drizzle ORM)** | Configurado com `WAL` (leituras e escritas simultâneas sem travamento) + `mmap_size` em RAM (até `1 GB` mapeado em memória durante sessões ativas para consultas em ~`0.05 ms`), zero containers Docker e `0%` de CPU em repouso. |
| **Processamento Multi-Core** | **`sharp` (`libvips` C++) + Node `worker_threads`** | Aproveita múltiplos núcleos da CPU em uploads de mapas 4K/8K e galerias para gerar variantes otimizadas (alta definição para o Mestre + WebP rápido para o Wi-Fi dos jogadores) e compactar backups `.zip` fora da thread principal. |
| **Autenticação & Segurança** | **Hash `scrypt` (`node:crypto`) + Cookie `HttpOnly` / Token** | 100% local e offline (funciona em Wi-Fi mesmo sem internet). Proteção estrita no servidor para todas as invariantes de visibilidade. |

### 2.3. Frontend Web Multiplataforma (`src/client/`)
| Camada | Tecnologia | Motivo da Escolha |
| :--- | :--- | :--- |
| **Core** | **React 19 + TypeScript + Vite** | Build rápido, tipagem compartilhada ponta a ponta (`src/shared/`) entre servidor e cliente. |
| **Estilização & UI** | **Tailwind CSS v4 + Primitivos Acessíveis (Radix / HTML Nativo `<dialog>`, `popover`)** | Design tokens semânticos para alternar temas e validar prévias visuais facilmente, com suporte completo a desktop e mobile. |
| **Ícones** | **Lucide React + SVGs Oficiais RPG Desk** | Conjunto consistente sem depender de emojis do sistema operacional, incluindo SVGs dedicados para dados (`d4`, `d6`, `d8`, `d10`, `d12`, `d20`, `d100`). |
| **Estado Remoto & Local** | **TanStack Query + Zustand** | Sincronização reativa invalidada/atualizada via eventos do Socket.IO + estado efêmero de mesa a 60+ FPS. |
| **Mapas, Iluminação & GPU** | **Konva (`react-konva`) + Camada WebGL2 (Shaders GPU) + WebWorkers** | Combina a precisão vetorial de interação (grid, pins, tokens) com aceleração por GPU na placa dedicada (iluminação suave, sombras 2D, partículas de clima como neve/neblina e dados 3D), escalando automaticamente para modo leve em celulares. |
| **Testes** | **Vitest** | Testes automatizados para motores críticos (fórmulas AST, rolador híbrido, decaimento de *Lembranças*, visibilidade anti-trapaça e banco SQLite). |

---

## 3. Identidade Visual & Iconografia ("Mesa Tática & Grimório Moderno")

1. **Direção de Arte:**
   - **Tema Escuro Padrão (*Obsidiana & Luz de Tocha*):** Superfícies em ardósia escura levemente aquecida (`#111318`, `#171a22`, `#1f2430`) para conforto visual em sessões longas, com cor de destaque primária em **Âmbar / Ouro Forjado** (`#f59e0b` / `#d97706`) e acentos semânticos para magia/visão, sucesso esmeralda e alerta carmesim.
   - **Tema Claro Opcional (*Pergaminho Tático*):** Tons de papel/pedra clara (`#f6f3ec`, `#ede8dc`) com tinta escura de alto contraste e detalhes em bronze/âmbar escuro.
2. **Tipografia 100% Local (Offline-Ready):**
   - **Display / Títulos Épicos, Cartas e Crônica:** *Cinzel* (serifada clássica inspirada em inscrições e livros de RPG).
   - **Interface, Fichas e Tabelas:** *Plus Jakarta Sans* / *Inter* (alta legibilidade em tamanhos compactos).
   - **Fórmulas, Dados e Logs Técnicos:** *JetBrains Mono* (`tabular-nums` para alinhamento numérico impecável).
3. **Logotipo e Sistema de Ícones "RPG Desk":**
   - **Marca / Ícone Oficial:** Um **dado d20 facetado pousado em destaque sobre a perspectiva chanfrada de uma mesa tática**, unindo imediatamente os conceitos *RPG* + *Desk*.
   - **Ícones da Bandeja do Windows 11 (`.ico` multi-resolução 16px–256px):** Variações com indicador luminoso de status (*Verde/Âmbar = Serviço Ativo*, *Cinza = Serviço Parado*, *Vermelho = Erro*).
   - **Manifesto Web / PWA:** Ícones dedicados para que jogadores na Wi-Fi possam fixar a mesa na tela inicial do celular.

---

## 4. Motores de Domínio (Cliente + Servidor)

### 4.1. Motor de Fórmulas Dinâmicas (Sem `eval`)
- Avaliador de AST seguro em `src/shared/engine/formula.ts` compartilhado entre cliente e servidor (`floor`, `ceil`, `round`, `min`, `max`, `abs`, `mod(x)`).

### 4.2. Motor de Rolagem Híbrido (Dados Físicos + Rolador Digital / 3D)
- Suporte nativo a `roll_source: 'physical'` (digitação rápida do dado jogado na mesa física) e `roll_source: 'digital'` (`crypto.getRandomValues()` / `crypto.randomInt()`), aplicando automaticamente modificadores de ficha + `action_modifiers` de climas/efeitos ativos por categoria (`combat`, `movement`, `investigation`, `interaction`, `perception`, `general`).

### 4.3. Motor de Mapas Multi-Perspectiva (GPU + WebWorkers)
- Camadas sincronizadas: Imagem Base & Calibrador de Grid -> Células Editáveis (`is_blocked`, zonas ambientais) -> Alcance Efetivo de Movimento -> Tokens (`0.5` a `3+` e montarias acopladas) -> Iluminação Dinâmica & 3 Estados de Visão (*Visível Agora*, *Memória Espacial*, *Desconhecido*) -> Pins & Ferramentas do Mestre (*"Visualizar como Jogador X"*).

### 4.4. Segurança, Persistência Isolada e Backups
- **Código vs. Dados:** O código versionado no GitHub nunca mistura dados pessoais de campanha. O banco SQLite (`rpgdesk.db`), segredos de sessão e mídias ficam em diretório de dados isolado (`data/`, listado no `.gitignore`, ou diretório configurável pelo usuário), com geração de backups `.zip` em 1 clique pelo Mini Console.

---

## 5. Estrutura de Pastas do Projeto

```text
RPG Desk/
├── docs/                           # Conceitos, modelagem, arquitetura, fluxos e prévia HTML
├── assets/
│   └── icons/                      # Logo SVG oficial (d20 + Mesa), app.ico e ícones de Tray Windows
├── src/
│   ├── shared/                     # Tipos compartilhados, constantes, validadores e motores puros (fórmulas/dados)
│   ├── server/                     # Fastify, Socket.IO, SQLite (Drizzle/migrations/seed), Workers multi-core e backup
│   ├── electron/                   # Processo principal Windows 11, System Tray e janela do Mini Console
│   └── client/                     # Aplicação Web React + Vite + Tailwind (Mesa, Fichas, IAM, Console UI)
├── data/                           # Ignorado no Git: banco local (rpgdesk.db), uploads WebP/4K e backups .zip
└── tests/                          # Testes automatizados (Vitest) de banco, segurança e motores
```

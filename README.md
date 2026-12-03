<div align="center">
  <img src="./assets/icons/logo.svg" alt="RPG Desk Logo" width="96" height="96" />
  <h1>RPG Desk</h1>
  <p><strong>Plataforma multiusuário em tempo real para mesas de RPG presenciais/locais via Wi-Fi</strong></p>
  <p>Serviço nativo para Windows 11 com Mini Console na Bandeja do Sistema (System Tray), Fichas Dinâmicas, Inventário por Contêineres, Lembranças com Esquecimento, Construção de Mapas por Arestas e Visão Tática acelerada por GPU.</p>
</div>

---

## Visão Geral

O **RPG Desk** centraliza a condução de campanhas de RPG (tendo **Old Dragon** como sistema inicial de referência e templates 100% editáveis ao vivo) diretamente em um serviço hospedado no Laptop do Mestre e acessível por todos os jogadores na **mesma rede Wi-Fi** através do navegador (PC, tablet ou celular — 100% offline-capable, sem depender de internet externa).

### Principais Recursos
- **Serviço Windows 11 em Segundo Plano:** Abre um **Mini Console de Status** com IP da rede Wi-Fi, **QR Code** para os celulares da mesa, contagem de conexões ao vivo, logs em tempo real e backup `.zip` quente em 1 clique. Ao fechar a janela (`X`), continua rodando silenciosamente na **Bandeja do Sistema (System Tray)**.
- **Governança Anti-Trapaça (`Dono` vs. `Mestre`) & IAM Local:** Contas 100% locais com bootstrap automático do primeiro `super_admin`; o dono administrativo da campanha pode jogar como `player` sem jamais ter acesso a segredos `gm_only` ou tokens ocultos.
- **Fichas Dinâmicas & Inventário por Contêineres:** Motor de fórmulas seguro (AST sem `eval`), campos customizáveis ao vivo, vínculos de aliados/montarias e transferência auditável de itens entre personagens, baús no mapa e perdidos/destruídos.
- **Lembranças com Esquecimento, Relógio Canônico & Rolagem Híbrida:** Cartas e diálogos decaem com o avanço do relógio (masmorra/cidade/viagem/combate) com **Visão Dupla do Mestre** (`👁️`); conferência transacional de turnos, bloqueios de ação prolongada, climas obrigatórios editáveis por criatura e suporte nativo a **dados físicos da mesa** ou **rolador digital (`d4`–`d100`)**.
- **Mapas Macro & Táticos com Construção por Arestas e GPU WebGL2:**
  - **Modo Jogo vs. Modo Edição + Tela Cheia** e rotação de imagens na importação ou em mapas existentes (`sharp` WebP multi-core).
  - **Construção estilo Jogos de Arestas:** paredes bloqueantes, paredes atravessáveis (cercas/muretas), portas e janelas com recorte automático de vãos; traçado em **Polilinha Contínua**, **Cômodo Retangular (4 Arestas)** ou **Segmento Único**, **Trava Angular (`90°`, `45°`, `30°`, `15°`)**, **Imã de Vértices (`◆`), Meio (`▲`) e Conexão em Arestas (`┬`)**, guias ortogonais, fixação `1px` livre ou no grid e **Desfazer (`Ctrl+Z`)**.
  - **Visão em 3 Estados & Tempo Real:** Raycasting 2D em WebWorker + iluminação/clima WebGL2, montarias acopladas, iniciativa, **Presença Online na Mesa**, **Sinalizadores (Pings)** com foco de câmera e **Prévia de Arraste em Equipe** com blindagem anti-trapaça.

---

## Como Instalar e Usar no Windows 11

### Pré-requisitos
- **Windows 11** (ou Windows 10+)
- **Node.js 22 LTS+** instalado ([nodejs.org](https://nodejs.org) — compatível com Node 22, 24 e 26+)

### 1. Iniciar em 1 Clique (Clonado via Git ou Baixado em `.zip` do GitHub)
- Dê um duplo clique no arquivo **[`Iniciar RPG Desk.cmd`](./Iniciar%20RPG%20Desk.cmd)** na pasta do projeto (você pode criar um atalho dele na Área de Trabalho ou Menu Iniciar).
  - **Na primeira execução**, o próprio `Iniciar RPG Desk.cmd` detecta automaticamente se `node_modules` ou os arquivos compilados ainda não existem, executa o `npm install` e o `npm run build` sozinho, baixa o binário local do Electron e abre o **Mini Console**!
- Caso prefira instalar manualmente pelo terminal (PowerShell / CMD):
  ```powershell
  npm install
  npm run build
  npm run start:fast
  ```
- O **Mini Console** abrirá exibindo o endereço da rede Wi-Fi (ex.: `http://192.168.1.12:3000`) e o **QR Code**.
- **Jogadores no Celular (PWA):** Basta ler o QR Code na mesma rede Wi-Fi e usar a opção *"Adicionar à Tela Inicial"* do navegador para abrir em tela cheia.
- **Fechar sem derrubar a mesa:** Clicar no `X` do Mini Console recolhe o serviço para os **ícones ocultos da Bandeja do Windows 11**. Para encerrar totalmente o processo, clique em **Encerrar Serviço** no rodapé do console ou no menu de clique direito do ícone na bandeja.

### Scripts Úteis de Desenvolvimento
```powershell
npm run dev          # Hot-reload de Servidor + Frontend Vite
npm run start:server # Inicia apenas o servidor HTTP/WebSocket na porta 3000 (sem Electron)
npm run typecheck    # Verificação estrita de tipos (Cliente + Servidor)
npm test             # Suíte automatizada Vitest (Etapas 1 a 8)
npm run build        # Gera ícones + compila Cliente, Servidor e Host Electron
```

> **Persistência, Backup e GitHub Desktop:** Seus bancos de dados (`data/rpgdesk.db` em modo `WAL`), imagens enviadas (`data/media/`) e backups compactados (`data/backups/*.zip`) ficam isolados na pasta `data/` (ignorada pelo `.gitignore`). Você pode publicar commits, trocar de branch ou atualizar o código pelo **GitHub Desktop** sem jamais perder ou expor suas campanhas.

---

## Documentação Técnica do Projeto

- [01 — Conceitos e Visão do Produto](./docs/01-conceitos.md)
- [Planejamento Técnico — Índice e Invariantes](./docs/planejamento-tecnico/README.md)
- [02 — Modelagem de Dados (SQLite WAL)](./docs/planejamento-tecnico/02-modelo-dados.md)
- [03 — Stack, Arquitetura & Design System](./docs/planejamento-tecnico/03-stack-arquitetura.md)
- [04 — Esboço das Telas e Fluxos UX](./docs/planejamento-tecnico/04-telas-fluxos.md)

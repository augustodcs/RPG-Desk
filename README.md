<div align="center">
  <img src="./assets/icons/logo.svg" alt="RPG Desk Logo" width="96" height="96" />
  <h1>RPG Desk</h1>
  <p><strong>Plataforma multiusuário em tempo real para mesas de RPG presenciais/locais via Wi-Fi</strong></p>
  <p>Serviço nativo para Windows 11 com Mini Console na Bandeja do Sistema (System Tray), Fichas Dinâmicas, Inventário por Contêineres, Lembranças com Esquecimento e Mapas Táticos acelerados por GPU.</p>
</div>

---

## Visão Geral

O **RPG Desk** centraliza a condução de campanhas de RPG (tendo **Old Dragon** como sistema inicial de referência e templates 100% editáveis ao vivo) diretamente em um serviço hospedado no computador do Mestre e acessível por todos os jogadores na **mesma rede Wi-Fi** através do navegador (PC, tablet ou celular — mesmo sem internet externa).

### Principais Pilares
- **Serviço Windows 11 em Segundo Plano:** Abre um **Mini Console de Status** com IP da rede Wi-Fi, **QR Code** para os celulares da mesa, contagem de conexões ao vivo, logs e backup `.zip` em 1 clique. Ao fechar a janela (`X`), continua rodando silenciosamente na **Bandeja do Sistema (System Tray)**.
- **Governança Anti-Trapaça (`Dono` vs. `Mestre`) & IAM Local:** Contas 100% locais com controle estrito de acesso; o dono administrativo da campanha pode jogar como `player` sem jamais ter acesso a segredos `gm_only`.
- **Fichas Dinâmicas & Templates Editáveis ao Vivo:** Motor de fórmulas seguro (AST) e campos customizáveis antes ou durante a sessão.
- **Lembranças com Esquecimento & Visão Dupla do Mestre:** Cartas, itens compartilhados sem posse e diálogos decaem com o avanço do relógio da aventura; o Mestre vê o original íntegro e alterna com 1 clique para enxergar exatamente a visão degradada do jogador.
- **Relógio Canônico, Conferência de Turno, Climas & Rolagem Híbrida:** Suporte nativo tanto a **dados físicos jogados na mesa** quanto ao **rolador digital (`d4`–`d100`)**, aplicando automaticamente modificadores de ficha e de clima/ambiente por categoria de ação.
- **Performance Sob Demanda:** SQLite em modo `WAL` mapeado em RAM, pipeline multi-core de imagens (`sharp` / Workers) e camada visual acelerada por GPU (`WebGL2`) com modo econômico automático para celulares.

---

## Como Executar (Desenvolvimento / Uso Local no Windows 11)

### Pré-requisitos
- **Windows 11** (ou 10+)
- **Node.js 22 LTS+**

### Passo a passo rápido
```powershell
# 1. Instalar dependências
npm install

# 2. Iniciar o RPG Desk (Servidor Local + Mini Console + Bandeja do Windows)
npm start
```

Para desenvolvimento com *hot-reload* completo (Servidor + Web + Console Electron):
```powershell
npm run dev
```

> **Persistência e Privacidade:** Seus bancos de dados (`data/rpgdesk.db`), uploads de mapas/itens e backups ficam isolados na pasta local `data/` (ignorada pelo Git), garantindo que atualizações via `git pull` nunca sobrescrevam suas campanhas.

---

## Documentação do Projeto

- [01 — Conceitos e Visão do Produto](./docs/01-conceitos.md)
- [Planejamento Técnico — Índice e Invariantes](./docs/planejamento-tecnico/README.md)
- [02 — Modelagem de Dados (SQLite WAL)](./docs/planejamento-tecnico/02-modelo-dados.md)
- [03 — Stack, Arquitetura & Design System](./docs/planejamento-tecnico/03-stack-arquitetura.md)
- [04 — Esboço das Telas e Fluxos UX](./docs/planejamento-tecnico/04-telas-fluxos.md)

# RPG Desk — 04. Esboço das Telas e Fluxos UX

Este documento mapeia a arquitetura de informação, os wireframes funcionais, a separação entre **Visão do Mestre**, **Visão do Jogador** e **Admin IAM**, além dos fluxos críticos de uso em mesa (desktop e mobile).

---

## 1. Mapa de Navegação e Rotas

```mermaid
flowchart TD
    Auth["/login e /cadastro (Local)"] --> Hub["/campaigns (Hub de Campanhas)"]
    Hub --> Profile["/perfil (Solicitar Papel Admin)"]
    Hub --> IAM["/admin/iam (Painel IAM - Admin/SuperAdmin)"]
    Hub --> NewCamp["Modal: Nova Campanha (Dono vs Mestre)"]
    Hub --> Camp["/campaigns/:id (Visao da Campanha & Consentimentos)"]
    Camp --> Adv["/adventures/:id (Mesa ao Vivo)"]

    subgraph Mesa["Mesa ao Vivo (/adventures/:id)"]
        MapView["Area Central: Mapa Macro / Tatico"]
        MuralView["Area Central: Mural & Regras da Casa"]
        ChronicleView["Area Central: Cronica (Descricao do Momento)"]
        SidePanel["Painel Lateral: Dados/Acoes | Interacoes | Turnos/Clima"]
        SheetDrawer["Drawer/Modal: Ficha Unica (Atributos, Inventario, Lembrancas, Vinculos)"]
    end

    Adv --> Mesa
```

---

## 2. Console do Serviço Local, Acesso, IAM e Governança

### 2.0. Mini Console do Serviço Windows 11 & Bandeja do Sistema (System Tray)
- **Janela Compacta do Host (no Laptop do Mestre):**
  - Exibe cabeçalho com o ícone oficial do **RPG Desk** (*d20 sobre mesa tática*), badge de estado (`Serviço Ativo na Porta 3000`) e uso leve de recursos.
  - **Card "Conectar Jogadores no Wi-Fi":** mostra o endereço da rede local (ex.: `http://192.168.15.10:3000`), botão **Copiar Link** e **QR Code** escaneável diretamente pela câmera dos celulares na mesa.
  - **Telemetria ao Vivo:** contagem de clientes conectados via WebSocket, status do banco SQLite (modo WAL) e mini-log das últimas operações do servidor.
  - **Ações Rápidas:** *Abrir RPG Desk no Navegador*, *Criar Backup (.zip)*, *Abrir Pasta de Dados* e *Pausar/Reiniciar Motor*.
- **Comportamento em Segundo Plano:**
  - Clicar no `X` da janela **oculta o Mini Console** e mantém o servidor operando silenciosamente na **Bandeja do Sistema do Windows 11** (menu de ícones/tarefas em segundo plano), com menu de contexto rápido para reabrir o console, abrir a mesa ou encerrar o serviço definitivamente.

### 2.1. Login, Primeiro Acesso (`super_admin`) e Cadastro Local (`/login`, `/cadastro`)
- Apenas formulário local de **E-mail / Usuário + Senha** (sem botões de Google/Discord/GitHub).
- Todo novo usuário cadastrado inicia como usuário comum (`user`), com acesso completo à plataforma.
- No menu de perfil, o usuário comum pode clicar em **"Solicitar Acesso Administrativo"** enviando uma justificativa para fila de aprovação do `super_admin`.

### 2.2. Painel IAM da Plataforma (`/admin/iam`)
- **Visível apenas para `admin` e `super_admin`.**
- **Aba Usuários:** busca por nome/e-mail, badge de papel (`user`, `admin`, `super_admin`), status (`active`, `suspended`), ações de suspender/reativar e redefinir senha.
- **Aba Solicitações de Papel (exclusiva `super_admin`):** lista pedidos pendentes para `admin` com botões **Aprovar** / **Rejeitar** e campo de observação.
- **Aba Auditoria IAM:** histórico cronológico de ações administrativas.

### 2.3. Hub & Criação de Campanha (`/campaigns` e `/campaigns/:id`)
- **Modal de Criação de Campanha:**
  - Campos básicos (Nome, Sistema inicial ex.: *Old Dragon*, Descrição).
  - **Configuração de Papéis Iniciais:** O criador (que será `owner_id`) escolhe seu próprio papel na mesa (`Mestre` ou `Jogador`) e pode já indicar/convidar quem será o **Mestre** e quem serão os **Jogadores**.
- **Painel de Membros e Consentimentos (`/campaigns/:id`):**
  - Exibe Dono administrativo, Mestre(s) ativo(s), Jogadores ativos e um **Log Transparente de Participação** (entradas, saídas e trocas de papel visíveis para toda a mesa).
  - **Regra visual anti-trapaça:** Se o Dono for `Jogador`, o botão de editar papéis de Mestre não permite autopromoção; convites/promoções para `gm`/`co_gm` aparecem na caixa **"Pendências de Consentimento"** exigindo aprovação do Mestre ativo (quando houver) e aceite do convidado.

---

## 3. Workspace Principal — "A Mesa ao Vivo" (`/adventures/:id`)

Layout em **3 zonas** no Desktop (com adaptação em abas inferiores no Mobile para jogadores usando dados físicos na mesa):

```text
+------------------------------------------------------------------------------------+
| [Campanha > Aventura]  [Sessao #4 AO VIVO]  [Relogio: Exploracao 10m | +1 Passo]  |
| [Clima: Frio Intenso]  [Turno: Elrond (R2)]  [Rolar Dado]  [Online: 5]  [GM/Player]|
+---------------------------------------------------+--------------------------------+
|  [Mapa]  [Mural]  [Cronica / Momento]  [Bestiario]|  PAINEL LATERAL                |
|                                                   |  [Acoes/Dados] [Chat NPC]      |
|                                                   |  [Turnos & Clima/Efeitos]      |
|            AREA CENTRAL INTERATIVA                |                                |
|     (Canvas Konva / Cards do Mural / Feed)        |  - Roll Prompts ao vivo        |
|                                                   |  - Entrada Dado Fisico /       |
|                                                   |    Botao Rolar Aleatorio       |
|                                                   |  - Log tecnico de rolagens     |
+---------------------------------------------------+--------------------------------+
| Barra Inferior Rapida: [Minha Ficha] [Inventario & Lembrancas] [Companheiros]      |
+------------------------------------------------------------------------------------+
```

### 3.1. Barra Superior Fixa (Header da Mesa)
- **Relógio Dinâmico e Conferência de Turno (controle do Mestre):**
  - Exibe tempo acumulado legível (ex.: *Dia 3 — 14:20*) + escala ativa (`Combate 6s`, `Masmorra 10m`, `Cidade 1h`, `Viagem 1d`).
  - Botão **`+1 Passo`** ou **`Avançar N Turnos`** abre automaticamente a **Janela de Resumo & Conferência do Turno** antes de efetivar a virada (atualizando efeitos, tochas, *Lembranças* e bloqueios prolongados após confirmação).
- **Badge de Clima / Ambiente Ativo:** Exibe o estado atual da aventura/mapa (ex.: *❄️ Caminho Gelado*). Clicar abre o popover de climas e efeitos ambientais (para o Mestre editar/aplicar; para o Jogador ver os impactos ativos em sua ficha).
- **Botão "Rolar Dado" (Rolador Rápido Híbrido):** Abre um popover compacto com:
  - Seletor de **Dados Digitais Aleatórios** (`d4`, `d6`, `d8`, `d10`, `d12`, `d20`, `d100`, quantidade + modificador), **ou**
  - Lançamento rápido de **Dado Físico** obtido na mesa.

---

### 3.2. Área Central: Mapas Multi-Perspectiva (Macro e Tático)

#### Visão do Jogador:
- **Mapa Macro:** Vê apenas a área geográfica revelada para ele e os *Pins* públicos/liberados (`visibility_scope`).
- **Mapa Tático:**
  - Vê **Desconhecido** (preto), **Memória Espacial** (cinza sombreado de salas já visitadas, sem inimigos fora de alcance) e **Visível Agora** (iluminado conforme `senses` + fontes de luz ativas).
  - Ao clicar em seu token (ou pet acoplado), o grid destaca o **alcance efetivo de movimento** (já descontando penalidades de clima/terreno).
  - **Bloqueio de Movimento:** Ao arrastar o token, o sistema impede soltar em células pintadas como bloqueadas (`is_blocked` — ex.: paredes internas de um castelo), atravessar `map_walls` fechadas, ou ocupar o mesmo espaço de outra criatura se `occupation_mode = 'blocked'`.

#### Visão e Ferramentas do Mestre (Barra Flutuante no Mapa):
1. **Subir & Calibrar Grid (Modo Setup do Mapa):**
   - Ao subir a imagem (ex.: planta de um castelo), o Mestre ativa **"Calibrar Grid"**: controles de `Tamanho da Célula (px)`, `Offset X / Y (px)` (ou arraste direto das linhas do grid sobre a imagem) e cor/opacidade, alinhando perfeitamente a grade sobre a arte.
2. **Pincel de Células (`map_cell_overrides`):**
   - **Pintar Parede / Área Bloqueada:** clica ou arrasta sobre células do grid (ex.: interior espesso das muralhas do castelo) marcando `is_blocked` e opcionalmente `blocks_light`.
   - **Pintar Zona Ambiental:** marca células com terreno difícil, gelo, armadilha climática etc.
3. **Paredes Finas & Portas (`map_walls`):** desenha linhas nas bordas para salas e portas (abrir/fechar porta com 1 clique).
4. **Luzes & Sentidos:** acopla tochas/itens acesos a tokens ou pontos fixos.
5. **Ocupação & Override:** alterna `Bloqueado` vs `Livre`; segurando `Alt` (ou toggle rápido) o Mestre move qualquer token sem restrição.
6. **Auditar Visão:** seletor *"Visualizar mapa como: [Jogador X]"* para conferir névoa e *Pins* antes de revelar.

---

### 3.3. Área Central: Mural da Aventura e Crônica ("Descrição do Momento")
- **Mural da Aventura (Substituto do WhatsApp):**
  - Seção superior fixa (`is_pinned`) para **Alinhamentos e Regras da Casa**.
  - Grade de cards com imagens de cenas marcantes, retratos de NPCs e itens compartilhados, cada um com badge de visibilidade (`Mestre`, `Público`, `Restrito`).
- **Crônica / Descrição do Momento:**
  - Timeline limpa apenas com narrativa (`channel = 'narrative'`) e marcos do relógio, separada da poluição visual de rolagens técnicas.
  - Botão ao fim da sessão para consolidar/editar o resumo da Crônica.

---

### 3.4. Painel Lateral Direito (Abas ao Vivo)

1. **Aba Ações & Dados:**
   - **Para o Mestre:** botão **"Pedir Rolagem (Improviso)"** -> escolhe jogador(es), escreve o pedido (ex.: *"Pescar: sucesso + tipo de peixe"*), escolhe a **categoria da ação** (`Combate`, `Movimento`, `Investigação`, `Interação`, `Percepção`, `Geral`), informa a fórmula e opcionalmente anexa uma mini-tabela aleatória. Pode salvar como ação recorrente.
   - **Para o Jogador (quando recebe um pedido ou dispara ação):**
     - O card mostra a fórmula, o **detalhamento automático dos modificadores** (Atributo da ficha + Buffs/Debuffs/Clima daquela categoria de ação!).
     - Oferece duas opções claras lado a lado:
       - **`Informar Dado Físico`:** campo numérico rápido para digitar o valor rolado na mesa física; o app soma os modificadores e aplica a mini-tabela.
       - **`Rolar Dado Digital`:** botão com ícone de dado que gera a rolagem aleatória (`d4`..`d100` / fórmula) na hora.
   - **Feed `dice_log`:** mostra todas as rolagens da sessão com selo discreto indicando `Físico` ou `Digital`.

2. **Aba Interações (NPCs & Trocas):**
   - Lista de conversas (grupo, 1-on-1 ou entre NPCs).
   - **Barra de Impersonação (Mestre):** seletor *"Falar como: [Nome e Avatar do NPC]"*.
   - **Ações na conversa:** botão **"Propor / Executar Troca"** (transfere item/moedas direto entre inventários) e botão **"Registrar em Lembrança"** (salva trecho importante na ficha dos participantes).

3. **Aba Turnos, Climas & Efeitos:**
   - **Rastreador de Iniciativa:** ordem de turno, botão *"Próximo Turno"*.
   - **Bloqueios de Turno (Ações Prolongadas):** lista criaturas atualmente ocupadas/bloqueadas (ex.: `🔒 Elrond — Explorando biblioteca (1/3 turnos)`), com botão para **Criar Bloqueio** (X turnos, status público, anotação privada e texto de retorno futuro), **Alterar Turnos**, **Editar Retorno** ou **Liberar/Cancelar Agora**.
   - **Clima & Ambientes da Cena:** seletor de presets (ex.: *Frio Intenso*, *Terreno Ruim*, *Neblina*, *Solo Sagrado*) ou criação rápida de novo estado. Ao ativar um ambiente obrigatório, exibe lista das criaturas afetadas com atalho para editar exceções individuais.
   - **Lista de Efeitos Ativos:** mostra tochas, magias, condições e vínculos com barra/contador restante no relógio e botão de **Encerrar Manualmente** (ex.: tocha apagada ou perdida).

---

### 3.5. Modal: Janela de Resumo e Conferência de Turno
Disparada sempre que o Mestre avança **1 turno ou N turnos de uma vez**:

```text
+-----------------------------------------------------------------------+
| CONFERENCIA DE VIRADA DE TURNO (+3 Turnos | Exploracao -> +30 min)    |
+-----------------------------------------------------------------------+
| 1. ALTERACOES NESTE TURNO (O que mudou antes da virada)               |
|    • PV: Elrond (-4 PV), Goblin #2 (Derrotado)                        |
|    • Itens: Carta do Conde -> Movida para Inventario de Lira          |
|                                                                       |
| 2. EFEITOS, LUZES E LEMBRANCAS QUE VAO EXPIRAR / DECAIR               |
|    [!] Tocha de Elrond vai apagar (faltavam 20 min)                   |
|    [!] Controle do Zumbi expira -> retorna ao controle do Mestre      |
|    [~] Lembranca "Mapa do Contrabandista" cai para 65% (borrada)      |
|                                                                       |
| 3. BLOQUEIOS DE TURNO EM ANDAMENTO / CONCLUIDOS                       |
|    [OK] Lira - "Vasculhar sala secreta" (3/3 turnos CONCLUIDO!)       |
|         Retorno preparado: [Voce encontra um alcapao sob o tapete...]  |
|         [x] Entregar retorno e desbloquear jogador ao confirmar       |
|                                                                       |
| 4. NOTA OPCIONAL PARA CRONICA ("Descricao do Momento")                |
|    [ O grupo atravessou a ala leste enquanto Lira revistava a sala. ] |
+-----------------------------------------------------------------------+
|  [Cancelar]                                [Confirmar Avanco de Turno]|
+-----------------------------------------------------------------------+
```

- Se o jogador ainda estiver com bloqueio ativo (ex.: `1/3`), na ficha e no token dele aparece o selo `🔒 Ocupado (restam 2 turnos)` sem revelar as anotações nem o retorno preparado pelo Mestre.

---

## 4. Ficha Única de Criatura (Drawer / Tela Completa)

A mesma estrutura atende **PCs**, **NPCs**, **Monstros (Template/Instância)** e **Companheiros/Montarias**:

### 4.1. Cabeçalho da Ficha
- Avatar, Nome, Tipo (`PC`, `NPC`, `Bestiário`, `Companheiro`), Categoria de Tamanho (`Pequeno 0.5`, `Médio 1x1`, `Grande 2x2`, etc.), Sentidos (visão normal/infravisão), Controlador atual e Controle de Visibilidade (Mestre).

### 4.2. Aba Atributos, Combate & Condições
- **Grid Dinâmico de Campos:** renderizado a partir de `adventure_sheet_fields` (Números, Barras Atual/Máximo como PV, Textos/Listas, Fórmulas calculadas).
- **Modo "Editar Template ao Vivo" (Mestre):** botão no canto superior que transforma a ficha em modo de estrutura — permite criar novo campo, mudar rótulo/fórmula ou ocultar campo para jogadores (`gm_only`) durante a sessão.
- **Indicador de Modificadores Efetivos:** campos alterados por clima/buff/debuff mostram o valor efetivo destacado (ex.: `Mov: 6m (base 9m, -3 Frio)`).
- **Subseção "Buffs, Debuffs & Clima na Criatura":**
  - Lista cada `active_effect` da criatura com seus modificadores por atributo e por categoria de ação (`Combate`, `Movimento`, `Investigação`, `Interação`).
  - O Mestre clica em **Editar** em qualquer efeito (mesmo um imposto por clima obrigatório como *Caminho Gelado*) para personalizar o impacto específico naquele personagem/NPC.

### 4.3. Aba Inventário & Contêineres
- Lista de itens atualmente naquele contêiner (PC, NPC ou alforje da montaria), com miniatura, peso/carga, tags mecânicas e toggle de **Equipado / Luz Acesa**.
- **Ações por Item:**
  - **Transferir / Mover Contêiner:** envia para outro personagem, cavalo, *Pin*/Baú do mapa ou marca como **Perdido / Destruído** (exigindo motivo opcional e gravando em `item_history`).
  - **Mostrar / Compartilhar sem Posse:** escolhe um ou mais jogadores para visualizar o item e gerar uma **Lembrança** na ficha deles sem remover o item do dono.
  - **Ver Histórico:** linha do tempo de posse do item.

### 4.4. Aba Lembranças (com Esquecimento & Visão Dupla do Mestre)
- Lista cards de lembranças (cartas lidas, itens perdidos, falas marcantes de NPCs).
- **Comportamento na Visão do Jogador:**
  - Exibe barra/indicador de nitidez da memória e o texto/imagem conforme o decaimento atual (íntegro, com lacunas `[...trecho borrado...]`, ou apenas resumo vago).
- **Comportamento na Visão do Mestre:**
  - Exibe o conteúdo **100% íntegro** por padrão (ex.: o texto completo da carta que o jogador pegou/leu e depois perdeu).
  - No cabeçalho de cada card de lembrança há um **ícone de olho (`👁️ Ver como o Jogador vê agora`)**: ao clicar, o card alterna instantaneamente para a visualização exata degradada que o jogador enxerga naquele tick do relógio, mostrando a porcentagem de fidelidade atual.
  - Botões do Mestre: **Recarregar Memória (100%)**, **Ajustar Fidelidade Manual** ou **Editar Resumo Vago**.

### 4.5. Aba Companheiros, Montarias & Vínculos
- Exibe criaturas vinculadas (ex.: *Cavalo de Carga*, *Lobo Companheiro*, *Zumbi Controlado*).
- Permite abrir a ficha/inventário próprio do companheiro, acoplar/desacoplar montaria no mapa tático e, para vínculos temporários, oferece ao Mestre o botão **"Retomar Controle (1 clique)"** (também disparado automaticamente se o efeito expirar no relógio).

---

## 5. Fluxos Críticos Resumidos

1. **Subir Planta de Castelo -> Calibrar -> Jogar:**
   `Mestre sobe imagem do castelo` -> `Abre Calibrar Grid (ajusta tamanho px e offset X/Y)` -> `Usa Pincel de Células para pintar paredes sólidas como bloqueadas` -> `Ativa cena para jogadores` -> `Jogadores movem tokens apenas pelas áreas livres dentro do alcance iluminado`.
2. **Entrada em Clima Hostil (Caminho Gelado):**
   `Mestre ativa ambiente obrigatório "Frio Intenso" na cena ou zona do mapa` -> `Sistema aplica debuff padrão em todos os PCs/NPCs expostos` -> `Mestre abre a ficha do Bárbaro agasalhado e edita o efeito para zerar a penalidade de Movimento, mantendo -2 em Investigação no Mago` -> `Ao pedir teste de Movimento ou Investigação, o card já aplica os valores individuais`.
3. **Rolagem Híbrida na Mesa:**
   `Mestre envia pedido "Investigar fechadura (Investigação)"` -> `Jogador vê fórmula + modificador de clima aplicado` -> `Jogador rola seu d20 físico na mesa e digita "14" (ou clica em "Rolar Digital" se estiver sem dados)` -> `Resultado detalhado vai para o dice_log`.
4. **Carta Lida e Perdida (Lembrança + Visão Dupla):**
   `Jogador A lê uma carta (item compartilhado ou perdido depois)` -> `Lembrança criada a 100%` -> `Mestre avança o relógio por dias de viagem` -> `Jogador vê trechos borrados ou resumo vago` -> `Mestre abre a aba Lembranças do Jogador A, lê a carta original completa e clica no ícone de olho para conferir exatamente o que o jogador ainda lembra`.
5. **Exploração Prolongada com Bloqueio de Turno + Conferência:**
   `Jogador decide vasculhar uma sala` -> `Mestre cria bloqueio de 3 turnos na ficha/token com anotação privada e retorno futuro` -> `Durante os turnos 1 e 2, jogador vê apenas que está ocupado` -> `Mestre avança para o turno 3` -> `Janela de Resumo do Turno lista efeitos expirados, mudanças de ficha/itens e destaca o bloqueio concluído` -> `Mestre revisa/edita o retorno, confirma a virada e o jogador recebe o desfecho e é desbloqueado`.

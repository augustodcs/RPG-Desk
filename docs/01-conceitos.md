# RPG Desk — Documento de Conceitos e Visão do Produto

Este documento consolida os conceitos, requisitos e mecânicas definidos na fase de ideação do aplicativo **RPG Desk**. Ele serve como base para o **Planejamento Técnico** (Modelo de Dados, Stack e Fluxo de Telas) e para as etapas de **Desenvolvimento**.

---

## 1. Contexto e Objetivo
- **Problema atual:** O Mestre e os jogadores organizam a campanha de forma fragmentada entre Word, planilhas, blocos de notas, Discord e WhatsApp (usado para discutir regras, alinhar mecânicas e compartilhar imagens geradas de itens e cenas).
- **Objetivo:** Centralizar o gerenciamento da aventura, fichas, inventário, sessões, interações e mapas em um único aplicativo.
- **Sistema inicial de referência:** **Old Dragon** (podendo ser expandido para outros sistemas).
- **Público, Rede e Hospedagem:** Foco inicial nas ferramentas do **Mestre**, arquitetado para **uso multiusuário simultâneo em tempo real na mesma rede Wi-Fi (LAN, 100% independente de internet)**, hospedado como um **serviço local no Laptop Windows 11** com **Mini Console de Status** recolhível para a bandeja de tarefas em segundo plano (System Tray).

---

## 2. Hierarquia da Estrutura e Governança
1. **Plataforma & IAM Local:** Contas locais na própria plataforma (sem login via provedores externos). Qualquer usuário pode se cadastrar livremente como usuário comum (`user`) com acesso à plataforma; promoções para papéis administrativos (`admin`) ocorrem apenas mediante solicitação aprovada por um `super_admin` no Painel IAM.
2. **Campanha / Universo:** Guarda-chuva geral (regras base, lore do mundo, participantes).
   - **Dono da Campanha vs. Mestre (Anti-Trapaça):** Quem cria a campanha é seu *Dono* administrativo e define quem será Mestre e quem será Jogador (podendo atuar apenas como Jogador). Mudanças de papel ou entrada de novos Mestres exigem **consentimento** e trilha visível — garantindo que um Dono que joga como Jogador nunca consiga se tornar Mestre para acessar dados sigilosos da campanha.
3. **Aventuras (Múltiplas):** Cada aventura possui seu próprio elenco ativo (PCs, NPCs, monstros), mapas, missões, sessões, climas/ambientes e mural.
4. **Sessões / Cenas:** Recorte de cada dia de jogo, agrupando eventos, descrições, interações e diário.

---

## 3. Pilares Conceituais

### 3.1. Sistema de Regras Flexível ("Templates Editáveis")
- **Biblioteca de Templates:** Presets prontos (ex.: *Old Dragon* com FOR, DES, CON, INT, SAB, CAR, CA, JP, BA, PV, Movimento, Carga/Moedas, Raça/Classe/Nível).
- **Instância por Aventura:** Ao criar uma aventura a partir de um template, o molde é copiado para aquela aventura.
- **Customização ao Vivo:** Todos os campos são criáveis e editáveis pelo Mestre **antes ou durante** a aventura (para adaptar regras da casa ou criar sistemas próprios).
- **Tipos de campos previstos:** Número/Atributo, Barra de Recurso (Atual/Máximo), Texto/Lista, Fórmulas simples (ex.: modificadores, CA, movimento).

### 3.2. Entidade Única de Criatura (PCs, NPCs, Monstros e Companheiros)
Todos compartilham o mesmo motor base de ficha, mudando apenas quem controla e o vínculo:
- **PCs (Jogadores):** Controlados pelos respectivos jogadores (ou pelo Mestre).
- **NPCs e Bestiário:** Controlados pelo Mestre; fichas de monstros podem ser instanciadas múltiplas vezes com vida/recursos independentes.
- **Companheiros, Montarias e Criaturas Controladas:**
  - Vinculados a um personagem ou NPC com dois tipos de vínculo:
    - **Permanente / Leal** (ex.: cavalo de carga/montaria, lobo de caça/ataque).
    - **Temporário / Condicional** (ex.: zumbi sob controle mental, aliado encantado) — permite ao Mestre retomar o controle com 1 clique quando a condição/duração acabar.
  - Companheiros/montarias possuem ficha própria e **inventário próprio** (ex.: alforjes do cavalo).

### 3.3. Inventário, Contêineres e Ciclo de Vida dos Itens
- **Itens como entidades ricas:** Nome, imagem (upload/URL), descrição, propriedades mecânicas e histórico de posse.
- **Modelo de Contêiner:** Um item aponta para onde está no momento:
  - Inventário de um PC, NPC ou Companheiro/Montaria;
  - Local/Baú em um mapa;
  - Estado **Perdido / Destruído** (mantendo registro histórico).
- **Transferência e Perda:** Itens podem ser transferidos entre personagens/cavalos, vendidos, roubados, largados no mapa ou perdidos.

### 3.4. Visibilidade e Mecânica de "Lembranças com Esquecimento"
- **Níveis de Visibilidade:** Toda entidade relevante (notas, pins, itens, interações) suporta controle de acesso: `Privado do Mestre`, `Público da Aventura` ou `Restrito a Jogador(es) específicos`.
- **Compartilhamento sem Transferência de Posse:**
  - Um jogador (ou o Mestre) pode mostrar/compartilhar um item (ex.: uma carta) com um ou mais jogadores.
  - O item permanece no inventário do dono original (que sempre vê o conteúdo completo e sem perda).
  - Para quem visualizou (ou para quem **perdeu/entregou** um item que possuía), é criado um registro na aba de **Lembranças** da ficha.
- **Decaimento / Esquecimento:** Com o passar do tempo no jogo (ou ação do Mestre), a lembrança perde fidelidade (trechos ficam borrados/lacunas ou viram um resumo vago). Rever o item com o dono "recarrega" a lembrança.
- **Visão Dupla do Mestre:** O Mestre sempre tem acesso ao conteúdo original completo da lembrança (ex.: uma carta lida e depois perdida) e pode alternar através de um ícone para enxergar exatamente a **visão degradada atual do jogador**.

### 3.5. Gerenciamento de Interações (Diálogos e Trocas)
- **Impersonação de NPCs:** O Mestre pode falar "como um NPC" (com nome e avatar) em uma caixa de diálogo estruturada com um jogador, com o grupo ou entre NPCs.
- **Gatilhos integrados à interação:**
  - **Troca / Comércio:** Entregar, vender ou comprar itens diretamente durante a interação, atualizando os inventários e registrando a transação.
  - **Registro em Lembrança:** Pontos-chave da conversa podem ser salvos automaticamente (ou marcados pelo Mestre) nas **Lembranças** dos participantes (também sujeitos ao decaimento temporal).

### 3.6. Mapas Multi-Perspectiva (Macro e Tático)
- **Visão Individualizada por Jogador:**
  - **Mapa Macro (Continente / Região):** Cada jogador possui sua própria camada de conhecimento e visibilidade de *Pins* (ex.: um explorador vê o mapa completo; outro vê apenas regiões que já visitou ou ouviu falar).
  - **Mapa Micro / Tático (Masmorra / Combate):** Visão dinâmica baseada em **Sentidos** (ex.: visão normal, infravisão) e **Fontes de Luz** (tochas, lanternas, magias) carregadas pelos tokens.
    - *3 estados de visão por jogador:* **Desconhecido** (preto), **Memória Espacial** (já explorado, sombreado, sem mostrar inimigos atuais fora da luz) e **Visível Agora** (iluminado).
- **Tamanhos de Token, Grid Editável e Ocupação:**
  - **Calibração e Edição do Grid pelo Mestre:** Ao subir a imagem de um mapa (ex.: planta de castelo ou masmorra), o Mestre pode ajustar tamanho/alinhamento (offset X/Y) do grid sobre a imagem e **pintar células bloqueadas** (ex.: paredes internas, abismos) para impedir que jogadores movam tokens para áreas intransponíveis, além de marcar zonas ambientais.
  - Criaturas possuem categorias de tamanho (ex.: Sub-quadrante/Pequeno como um cão, Médio 1×1, Grande 2×2, Enorme 3×3+).
  - **Modo de Ocupação Alternável:** O grid pode operar em modo **Bloqueado** (impede ocupar o mesmo quadrante de criaturas médias/grandes) ou **Livre** (permite sobreposição e passagem por cima, ex.: manobras acrobáticas).
  - Tokens pequenos/pets podem dividir quadrante (renderizados menores e sobrepostos), e montarias acoplam o token do cavaleiro.
- **Movimentação e Alcances por Atributos:** O mapa lê o deslocamento efetivo da ficha do personagem (influenciado por raça/carga/armadura e por climas/terrenos/efeitos ativos) para destacar alcance de movimento e ataques no turno (com *override* livre do Mestre).

### 3.7. Turnos com Escala Temporal Dinâmica, Conferência e Bloqueios
- **Relógio de Escala Variável:** O turno se adapta ao momento do jogo:
  - *Combate:* segundos;
  - *Exploração / Masmorra:* minutos (ex.: turnos de 10 min para tochas);
  - *Cidade / Social:* horas;
  - *Viagem / Acampamento:* dias ou semanas.
- **Janela de Resumo e Conferência na Mudança de Turnos:** Ao avançar `1` turno ou vários turnos de uma vez, é exibida uma janela de resumo para o Mestre conferir alterações ocorridas no turno (fichas, itens), efeitos/tochas prestes a expirar, decaimento de *Lembranças* e ações prolongadas concluídas antes de consolidar a virada.
- **Bloqueios de Turno (Ações Prolongadas):** O Mestre pode criar um bloqueio de `X` turnos para uma criatura em tarefa demorada (ex.: explorar uma sala por 3 turnos), retendo o retorno/desfecho até a conclusão da ação. O jogador vê apenas que está ocupado e quantos turnos faltam; o Mestre pode editar a duração/anotação ou retirar o bloqueio a qualquer momento.
- **Conexão com Efeitos e Recursos:** Durações de tochas, magias, condições, controle mental e decaimento de *Lembranças* respondem ao avanço do relógio.
- **Durações Flexíveis:** Todo efeito/recurso suporta duração **finita**, **ilimitada** ou **remoção/encerramento manual imediato** (ex.: tocha perdida, apagada ou largada antes do fim da duração).

### 3.8. Climas, Estados de Ambiente e Buffs/Debuffs Contextuais
- **Climas e Ambientes da Cena/Mapa:** A aventura ou regiões específicas de um mapa podem ter estados ativos (ex.: frio intenso, terreno difícil, neblina, solo sagrado) que geram debuffs ou bônus às entidades presentes.
- **Presets Pré-Definidos e Edição Individual:** Buffs e debuffs possuem opções pré-definidas e editáveis pelo Mestre. Quando um ambiente obrigatório impõe uma condição (ex.: caminho gelado aplica *Frio* a todos), o Mestre pode editar os modificadores individualmente por jogador ou NPC para refletir preparo/resistência diferente.
- **Impacto por Tipo de Ação:** Os modificadores de atributos e condições são classificados e considerados automaticamente conforme o tipo de ação realizada (*batalha, movimentação, investigação, interação, percepção*, etc.).

### 3.9. Ações Personalizadas, Rolagem Híbrida, "Descrição do Momento" e Mural
- **Dados Físicos + Rolador Digital Aleatório:** Embora a mesa utilize dados físicos como prática principal (permitindo informar o valor tirado na mesa e somar os modificadores da ficha/ambiente), o aplicativo conta com rolador digital aleatório completo para dados de RPG (`d4`, `d6`, `d8`, `d10`, `d12`, `d20`, `d100` e fórmulas).
- **Ações Improvisadas em Sessão:** O Mestre pode criar pedidos de rolagem (*Roll Prompts*) na hora (ex.: *"Pescar: 1d20 para sucesso + 1d20 para tipo de peixe"*), classificando por tipo de ação, podendo vincular a mini-tabelas aleatórias rápidas e salvar ações recorrentes na ficha/aventura.
- **"Descrição do Momento" e Crônica da Sessão:** Canal narrativo separado do log técnico de dados para registrar descrições em texto durante os turnos e cenas, consolidando automaticamente a crônica/resumo geral da sessão.
- **Mural da Aventura (Substituto do WhatsApp):** Galeria de imagens de cenas marcantes, itens compartilhados e registro fixo de **Alinhamentos / Regras da Casa** combinadas pelo grupo.

---

## 4. Roadmap Recomendado

### Antes do Código (Planejamento Técnico — Concluído em `docs/planejamento-tecnico/`)
1. **Modelagem de Dados (`02-modelo-dados.md`):** Entidades, relacionamentos, SQLite em modo WAL/RAM, IAM local, governança Dono vs. Mestre, visibilidade/sigilo no servidor e climas/turnos.
2. **Definição da Stack (`03-stack-arquitetura.md`):** Serviço Local Windows 11 (Electron Host + System Tray + Mini Console com QR Code LAN) + Node.js/Fastify + Socket.IO + SQLite (`better-sqlite3`) + Pipeline Multi-Core (`sharp` / Workers) + React + Vite + TypeScript + Tailwind + Konva/WebGL2 (aceleração GPU sob demanda) + Identidade Visual *"Mesa Tática & Grimório Moderno"* (ícone d20 sobre mesa tática).
3. **Esboço das Telas e Fluxos (`04-telas-fluxos.md`):** Mini Console do Serviço, Visão do Mestre vs. Visão do Jogador vs. Admin IAM e fluxos críticos.

### Desenvolvimento Incremental
0. **Etapa 0.5 — Serviço Host Windows 11, Bandeja do Sistema & Identidade Visual:** Repositório Git/GitHub, Design System ("Mesa Tática & Grimório Moderno") + ícone oficial d20/Mesa, servidor local LAN Wi-Fi com QR Code, Mini Console de status e execução em segundo plano no System Tray.
1. **Etapa 1 — Núcleo, IAM, Fichas e Inventário:** Setup inicial `super_admin`, Auth local + Painel IAM, Campanhas com governança por consentimento, motor de templates editáveis (+ preset Old Dragon), Criaturas (PCs, NPCs, Pets/Montarias) e Inventário por contêineres com imagens processadas em multi-core.
2. **Etapa 2 — Sessão, Relógio, Clima, Ações e Lembranças:** Mural/Alinhamentos, Sessão + "Descrição do Momento", Interações com NPCs, Relógio com janela de resumo/conferência e bloqueios de turno, Climas e Buffs/Debuffs por categoria de ação, Lembranças com decaimento e visão dupla do Mestre, e Rolagem Híbrida (dados físicos + rolador digital aleatório).
3. **Etapa 3 — Mapas Multi-Perspectiva e Combate Tático:** Mapa Macro com visibilidade individual, Mapa Tático com grid calibrável e células editáveis/bloqueadas, modo de ocupação (bloqueado/livre), tamanhos/sobreposição, movimento efetivo por atributo/clima, iluminação/névoa de guerra 3 estados por token e iniciativa.
4. **Etapa 4 — Refinamento Multiusuário em Tempo Real:** Otimizações mobile/desktop para jogadores ao vivo, notificações e polimento.

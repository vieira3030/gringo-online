# Gringo Online

Jogo de cartas Gringo para 2 a 6 jogadores, cada um no seu computador, através do browser.

## Instalar e correr

Precisas do Node.js 18 ou superior (https://nodejs.org).

```
npm install
npm start
```

O servidor arranca em http://localhost:3000.

## Jogar com amigos na mesma rede (casa, escola)

1. Corre `npm start` num dos computadores (se o Windows perguntar pela firewall, carrega em Permitir).
2. Descobre o IP desse computador (`ipconfig` no Windows, por exemplo 192.168.1.20).
3. Os outros abrem `http://192.168.1.20:3000` no browser.
4. Um cria a sala e os outros entram com o código de 4 letras (ou com o link "Copiar link da sala").

## Jogar pela internet (cada um em sua casa)

Põe a pasta num repositório do GitHub e publica-a num serviço gratuito de Node.js, como o Render:

1. Em https://render.com: New → Web Service → escolhe o repositório.
2. Build command: `npm install` · Start command: `npm start`.
3. Partilha o endereço que o Render te dá (por exemplo https://gringo-xxxx.onrender.com).

No plano gratuito, o servidor adormece quando não é usado e pode demorar cerca de 1 minuto a acordar no primeiro acesso.

## Regras implementadas

- Objetivo: ficar com menos pontos. A = 1, 2–10 = o próprio número, J, Q e K = 10, reis vermelhos (K♥ K♦) = −3.
- Cada jogador recebe 4 cartas viradas para baixo e só pode ver 2 no início.
- Na sua vez, tira uma carta do baralho (só ele a vê) e troca-a por uma das suas ou deita-a fora.
- **Cobrir**: quando alguém deita fora uma carta (por ex. um 6) e sabes onde tens um 6, clicas nele e pões por cima. Ficas com menos uma carta.
- **Só uma vez**: se outra pessoa cobrir a seguir, não vale — volta a ficar com a carta e apanha mais uma sem ver. O mesmo acontece se a carta que jogaste não for igual.
- **Cobrir com a carta de outro**: se sabes que outro jogador tem um 6, clicas no 6 dele e depois numa carta tua. O 6 dele cobre a mesa e ele fica com a tua carta. Ficas com menos uma. Se não for um 6, apanhas uma carta sem ver.
- **Par**: se tiras uma carta e sabes que tens outra igual, jogas as duas logo (uma cobre a outra).
- **Valete (J)**: trocas uma carta com outro jogador, sem ninguém ver.
- **Dama (Q)**: vês uma carta tua.
- **Rei (K)**: vês uma carta de outro jogador e decides se a trocas por uma tua.
- Os poderes só contam quando a figura é tirada do baralho e deitada fora.
- **Gringo**: dito na tua vez. Joga-se mais uma volta (quem disse já não joga) e contam-se os pontos.
- **Sem cartas**: se alguém ficar sem cartas, contam-se os pontos.
- Ganha a ronda quem tiver menos pontos. Os pontos vão-se somando de ronda para ronda.

### Opções do anfitrião (na sala de espera)

- **Número de rondas**: 1, 3, 5, 10, 20, qualquer número entre 1 e 20, ou sem limite. No fim ganha quem tiver menos pontos somados.
- **Pode-se cobrir a mesma carta várias vezes** (desligado por defeito).
- **Quem fica sem cartas acaba logo a ronda** (desligado por defeito: os outros jogam mais uma vez).

### Chat

Os jogadores falam entre si no separador **Chat**, à direita. Há emojis e frases rápidas, aviso de quem está a escrever, e a mensagem aparece também num balão por cima de quem a escreveu. Quem estiver no separador Atividade recebe a mensagem como aviso no canto.

### Voz

Carrega no microfone 🎙️ no topo para entrar na conversa de voz. Os jogadores que entram na voz ligam-se uns aos outros diretamente (o servidor só faz as apresentações), por isso quase não pesa no Render.

- Carrega outra vez no microfone (ou na tecla **M**) para silenciar. O **✕** sai da voz.
- Quem está na voz tem um 🎙️ ao pé do avatar (🔇 se estiver silenciado). Quem está a falar fica com um anel verde.
- Usa **auriculares**, senão há eco.
- **Câmara 📷:** quem está na voz pode ligar a câmara com o botão 📷 (aparece ao lado do microfone). As câmaras aparecem no topo da barra lateral, só para quem está na voz. Sair da voz desliga a câmara.
- O vídeo é pequeno de propósito (320×240, 15 imagens por segundo, cerca de 200 kbps por pessoa) para não pesar no upload de quem joga em casa. Com 6 pessoas, cada um envia 5 vídeos, por isso convém ligar a câmara só a quem quer.
- **O microfone só funciona em HTTPS ou em `localhost`.** Pelo endereço do Render (https) está tudo bem. Na rede local, com `http://192.168.x.x:3000`, o browser recusa o microfone e a voz não arranca (o jogo e o chat continuam a funcionar).
- Em redes restritas (escolas, alguns dados móveis) a ligação direta pode falhar. Aí é preciso um servidor TURN. No Render, cria a variável de ambiente `ICE_SERVERS` com uma lista JSON, por exemplo:

```
[{"urls":"stun:stun.l.google.com:19302"},{"urls":"turn:o.teu.turn:443","username":"utilizador","credential":"palavra-passe"}]
```


## Novidades

### Voz e câmara (botão ⚙️ no topo)

- **Escolher microfone, câmara e colunas.** A escolha fica guardada no browser. Escolher as colunas só funciona no Chrome e no Edge.
- **Silenciar só para ti:** o 🔇 junto ao nome do jogador (lista, lugar ou câmara ampliada). Fica guardado pelo nome.
- **Falar só com uma tecla premida** (por defeito `V`, podes mudar). No telemóvel, segura o botão 🎙️. A tecla `M` continua a silenciar tudo.
- **Câmaras:** clica numa para a ver maior. Nas definições escolhes entre quadradinhos na barra lateral ou por cima do lugar de cada jogador (por defeito, este último no telemóvel).
- **Bolinha de qualidade** junto a cada nome: verde, amarela ou vermelha. Junta o tempo de resposta de cada pessoa ao servidor com a qualidade da ligação de voz direta contigo. Passa o rato por cima para ver os números.
- **Reações** (botões por baixo das tuas cartas, ou os emojis do chat) voam a partir do lugar de quem as envia.

### Robustez

- **15 segundos de graça:** se a ligação de alguém cair, a vez dele espera 15 s antes de ser saltada. Quem volta nesse tempo continua como se nada fosse.
- **Identidade guardada:** a tua identidade na sala fica no browser (não só no separador). Se fechares o separador, abre o link outra vez ou usa "Voltar à sala" na página inicial. Para testar sozinho com dois separadores no mesmo PC, abre o segundo com `?aba=2` no fim do endereço (por exemplo `http://localhost:3000/?aba=2`). Sem isso, o separador mais recente fica com a sala e o outro é desligado.
- **Salas que sobrevivem a reinícios.** O servidor guarda as salas e o ranking:
  - **Upstash Redis (recomendado no Render gratuito).** Cria uma base grátis em https://upstash.com e, no Render, define `UPSTASH_REDIS_REST_URL` e `UPSTASH_REDIS_REST_TOKEN`.
  - **Ficheiro** (por defeito, `data/gringo-data.json`, ou o que puseres em `DATA_FILE`). Chega no teu computador. No Render gratuito o disco é apagado quando o serviço adormece, por isso aí usa o Upstash.
  - `DATA_FILE=none` desliga o armazenamento.
  - Depois de um reinício, os jogadores têm 60 s para voltar antes de perderem a vez. O servidor também guarda tudo ao receber o sinal de desligar.
- **Aviso de "é a tua vez"** com som, título do separador a piscar e (se ligares nas definições) notificação do sistema.
- **Tempo por jogada** (opcional, o anfitrião escolhe 20 a 90 s). Quem não joga a tempo perde a vez e a carta tirada vai para a mesa, sem poder.

### Jogo

- **Espetadores:** quem chega com o jogo a decorrer (ou com a mesa cheia) vê a mesa e pode escrever no chat. Na sala de espera pode sentar-se se houver lugar. Não usam voz nem câmara.
- **Bots:** o anfitrião junta bots na sala de espera (🤖 Adicionar bot). Só usam o que um jogador veria (as cartas que espreitaram, as que puseram na mão) e tentam cobrir a mesa com reflexos humanos. Com um bot já podes jogar sozinho.
- **Revanche:** no fim do jogo, o anfitrião carrega em 🔁 Revanche e começa logo outro jogo com os mesmos jogadores. Os outros podem pedir revanche.
- **Ranking (🏅):** guarda as partidas acabadas com 2 ou mais pessoas (os bots não contam): jogos, vitórias, percentagem e pontos por ronda. Se um bot ficar à frente, ninguém ganha esse jogo.

### Telemóvel

O ecrã de jogo foi adaptado a telemóveis: adversários em duas colunas, cartas e botões com tamanho de toque, barra de topo compacta, avisos no topo. Foi testado com um simulador de telemóvel (390×844) com 6 jogadores e 6 câmaras ligadas, mas **não num telemóvel de verdade**. Se algo ficar estranho num aparelho concreto, diz-me qual.

### Testes

Os testes que usei estão na pasta de trabalho da conversa, não neste projeto. Para as variáveis `BOT_SCALE` (bots mais rápidos) e `GRACE_MS` (tempo de graça) existem no servidor só para testes.

## Correções (16 dez 2026)

Testes feitos a partidas completas (humanos e bots), a quedas de ligação, a reinícios do servidor e à interface no PC e no telemóvel. O que estava mal e ficou corrigido:

- **Autogringo na própria vez travava o jogo.** Quem cobria a mesa com a sua última carta durante a sua própria vez ficava com a vez presa, apesar de já não poder jogar. Agora a vez passa logo ao seguinte e a carta que tivesse acabado de tirar vai para a mesa.
- **Uma falha de rede podia expulsar alguém do jogo.** Se a ligação caísse no fim de uma ronda e o anfitrião começasse logo a seguinte, a pessoa perdia o lugar e os pontos e voltava como espetador. Agora quem está dentro dos 15 segundos de graça mantém o lugar.
- **Sala de espera cortada no telemóvel.** O painel era mais largo do que o ecrã, com o texto e o botão de copiar o link cortados.
- **Botão "Copiar link" pequeno de mais** para o dedo no telemóvel.
- **Avisos a taparem a mesa no telemóvel.** Agora mostram-se no máximo dois de cada vez, mais pequenos, e mensagens repetidas juntam-se numa só (×2, ×3...).

## Novidades (16 dez 2026)

### Controlo do anfitrião

- **Tirar alguém da mesa:** o ✕ ao lado do nome de cada jogador (só o anfitrião o vê). Serve para quem fechou o browser e não volta, e também para bots. As cartas dele voltam ao baralho e o jogo continua. Se quem sair tiver dito gringo, ou ficar só um jogador, a ronda acaba.
- **Espetadores entram na ronda seguinte:** quem chega a meio carrega em "Quero entrar na ronda seguinte" e é sentado automaticamente quando a ronda nova começa. Entra com a média dos pontos dos outros, para não ter vantagem por chegar tarde.

### Cartas a voarem

As cartas viajam pelo ecrã nas trocas do Valete e do Rei, nas coberturas (incluindo quando se usa a carta de outro jogador), nas penalizações e ao tirar do baralho. Assim vê-se logo o que aconteceu, em vez de só um brilho.

### Resumo por ronda e prémios

- Tabela **ronda a ronda** no fim de cada ronda e no fim do jogo, com o melhor de cada ronda a verde e a linha dos totais.
- **Prémios** no fim do jogo: Reflexos de gato (quem cobriu mais depressa), Rei das coberturas, Mão mais rápida do que a cabeça (mais enganos), Fazedor de pares, Mestre das figuras, Gatilho fácil e Melhor ronda.

### Bots com níveis

Na sala de espera escolhe-se **🙂 Fácil**, **😐 Normal** ou **😈 Difícil**. Muda a memória (o fácil esquece-se de cartas que viu), os reflexos a cobrir, a vontade de trocar cartas e o cuidado a dizer gringo. Numa mesa com os três níveis, ao fim de 30 rondas: fácil 12,5 pontos por ronda e 5 rondas ganhas; normal 11,3 e 9; difícil 7,5 e 17.

### Telemóvel

- **Instalar no ecrã inicial:** ícone próprio e abertura sem a barra do browser. No Android aparece um botão "Instalar no telemóvel"; no iPhone é pelo botão de partilha do Safari → Adicionar ao ecrã principal. Funciona pelo endereço do Render (https).
- **Partilhar a sala** pelo menu do telemóvel (WhatsApp, mensagens) em vez de só copiar o link.
- **Vibração** quando é a tua vez (Android; liga-se e desliga-se nas definições ⚙️).

## Poderes e feedback (16 dez 2026, noite)

- **O poder é da carta que vai para a mesa.** Se tirares um Rei do baralho e decidires ficar com ele, trocando-o pela tua Dama, é a Dama que vai para a mesa — e é o poder da Dama que ganhas. O mesmo para o Valete. Antes só contava a carta tirada do baralho.
- **Anúncio grande no meio do ecrã** quando acontece algo importante: poder da Dama, do Valete ou do Rei (roxo), par e cobertura (verde), engano e gringo (vermelho). Diz sempre quem foi e o que vai acontecer.
- **Carta espreitada em grande.** Ao usar a Dama ou o Rei, a carta aparece ampliada no meio do ecrã com "memoriza!", em vez de só acender na mão. Desaparece quando acabas o poder.

- **Cobrir sem perder o poder.** Se jogares uma figura e tiveres outra igual na mão (dois Valetes, por exemplo), aparece o botão "⚡ Também tenho um J": pões a segunda por cima, ficas com menos uma carta, e o poder continua à tua espera para usares a seguir. Vale para a Dama, o Valete e o Rei.

- **Botão de sair** (🚪 no canto superior direito): volta ao ecrã inicial. Pede confirmação e avisa se estás a meio de uma ronda. As tuas cartas voltam ao baralho e os outros continuam a jogar; podes voltar a entrar com o código da sala.
- **Os bots já não deitam fora os reis vermelhos.** Antes cobriam a mesa com um K♥ ou K♦ como se fosse um rei qualquer, quando na verdade vale −3 e é a melhor carta do jogo.

## Novidades (18 dez 2026)

### Microfone ao sair da sala (correção)

Ao carregar em 🚪 o microfone continuava ligado: o indicador do browser ficava aceso e os outros continuavam a ver-te na voz. A razão era pequena e difícil de ver — o `Voice` do `voice.js` é declarado com `const`, por isso **não** existe em `window.Voice`, e o teste `if (window.Voice && ...)` nunca era verdade. Agora a voz é desligada antes de se sair da sala (os outros recebem o aviso a tempo) e o microfone e a câmara são mesmo parados. Ao voltar a entrar, a voz fica desligada até se carregar outra vez no 🎙️.

### Perfil: avatar e código pessoal

- **Avatar** à escolha entre 24 bichos, no botão ao lado do nome (ou no 👤 dentro do jogo). Aparece no lugar de cada jogador, na classificação, no chat e no pódio.
- **Código pessoal:** cada browser gera um código que vai com cada entrada na sala. É por ele que o ranking sabe que és tu, mesmo que escrevas o nome de outra maneira — e impede que outra pessoa fique com os teus pontos só por escrever o teu nome. No 👤 podes copiá-lo e colá-lo noutro aparelho para as partidas contarem todas para o mesmo jogador.
- As partidas antigas, de antes disto, continuam a contar pelo nome.

### Modo torneio

Na sala de espera, em **Torneio**, escolhe-se 3, 5, 7 ou 10 partidas (ou desligado). A partir daí:

- O topo mostra 🏆 **2/5** — em que partida vai a série.
- No fim de cada partida aparece a **tabela acumulada**: partidas ganhas e pontos somados de cada um.
- O botão de revanche passa a chamar-se **Partida 3 de 5**.
- No fim sai o **campeão do torneio**: ganha quem vencer mais partidas; em caso de empate, quem tiver menos pontos somados. A revanche seguinte começa um torneio novo.

O torneio sobrevive a reinícios do servidor, como o resto da sala.

### Ranking com estatísticas e confrontos

O 🏅 passou a ter três separadores:

- **Tabela** — como antes, agora clicável para ir ao perfil de cada jogador.
- **Estatísticas** — partidas, vitórias, taxa de vitória, pontos por ronda, rondas jogadas e ganhas, melhor ronda de sempre, gringos, coberturas certas e falhadas, pares e poderes usados.
- **Confrontos** — escolhem-se dois jogadores e vê-se quem acabou à frente de quem, partida a partida, com o histórico das últimas dez.

Algumas destas contas só existem para as partidas jogadas a partir desta versão.

### Imagem do fim da partida

No fim do jogo há um botão **📸 Guardar imagem**: gera um cartão com o pódio, a classificação completa e os prémios. No telemóvel abre a partilha do sistema (manda-se direto para o grupo do WhatsApp); no computador descarrega o ficheiro.

### Tutorial guiado

Na primeira visita aparece sozinho e aponta para as partes do ecrã, uma de cada vez. Dentro do jogo mostra a mesa: as tuas cartas, o baralho, a mesa, os botões, a classificação, o chat e a voz. Pode ser repetido a qualquer momento em **🎓 Ver tutorial** (ecrã inicial) ou no **?** das regras.

### Som

Já existia desde a versão anterior e continua igual: cartas, coberturas, poderes, gringo, fim de jogo e aviso de vez, com o 🔊 a ligar e desligar.

### Correção de fundo

Vários sítios do ecrã liam o nome de um jogador pelo lugar que ocupava sem verificar se ele ainda estava na mesa. Com o botão de sair isso começou a dar erros de JavaScript a meio de um desenho. Passou tudo a usar uma função que devolve vazio quando o lugar já não existe.

## Revisão de interface e reforço do servidor (26 dez 2026)

### Os primeiros segundos, com o Render a acordar

Antes, quem chegava a um servidor adormecido escrevia o nome, carregava em "Criar sala nova" e durante quase um minuto não acontecia **nada**: nem o botão mudava, nem aparecia qualquer mensagem. A bolinha da ligação ainda piorava a situação, porque dizia `Ligado` desde o início — estava escrito à mão no HTML, antes de haver ligação nenhuma. Pela frente, aquilo parecia avariado.

Agora:

- A bolinha começa amarela em **A ligar…** e só passa a verde quando o socket liga mesmo. Fica amarela outra vez sempre que a ligação se perde.
- Ao carregar em criar ou entrar, o botão passa a **A entrar…** e desativa-se, para não haver segundos cliques.
- Ao fim de 3,5 segundos sem resposta aparece uma caixa a explicar que o servidor adormece quando ninguém joga e que a primeira entrada pode demorar até um minuto, com uma barra a andar. Quem entra num servidor já acordado nunca chega a ver isto.
- Ao fim de 75 segundos o jogo desiste e diz para tentar outra vez, em vez de ficar eternamente à espera.

### Mesa compacta no telemóvel

Com 6 jogadores num ecrã de telemóvel, os cinco painéis dos adversários ocupavam o ecrã inteiro: a mesa espreitava na margem de baixo e a **própria mão ficava completamente fora de vista**, obrigando a arrastar a página para cima e para baixo a cada jogada. Cinco mãos tapadas, que não dizem nada a ninguém, estavam a ocupar mais espaço do que tudo o que interessa.

A partir de 4 jogadores, e só até 700 px de largura, os adversários passam a painéis pequenos em duas colunas: avatar e nome numa linha, cartas reduzidas por baixo. Só ficam as etiquetas que mudam o jogo (gringo, poder, a religar, desligado); a vez continua a ver-se pela moldura verde, que é bem mais visível do que a etiqueta. As cartas ficam pequenas mas mantêm uma área de toque de dedo à volta, para continuar a dar para cobrir e para apontar com o Valete e o Rei. No computador, e com 2 ou 3 jogadores, fica tudo como estava.

Dois ajustes a acompanhar:

- **Os avisos deixaram de tapar a barra de cima.** A posição deles era fixa em 56 px, mas no telemóvel a barra dobra em duas linhas. Agora a altura real é medida e os avisos ficam sempre por baixo.
- **Deixou de haver aviso a repetir o anúncio.** Cada jogada importante mostrava o cartaz grande *e* um aviso pequeno a dizer o mesmo, que no telemóvel calhava mesmo por cima do cartaz. Em ecrãs estreitos fica só o cartaz.

### Sala de espera

- **O botão principal deixou de ser um botão morto.** Sozinho na sala, dizia "À espera de mais jogadores (ou junta um bot)…" e não fazia nada; quem queria experimentar tinha de descobrir o botão secundário lá em cima. Agora diz **"🤖 Juntar um bot e começar"** e faz as duas coisas. Com duas ou mais pessoas, volta a ser "Começar jogo".
- **As regras da sala começam recolhidas**, com um resumo numa linha ("5 rondas · bots normal"). Abertas, as cinco definições com explicação faziam a página crescer até quase quatro ecrãs de telemóvel e empurravam o botão de começar para fora de vista. Quem abrir o painel fica com ele aberto nas salas seguintes.

### Reforço do servidor

A revisão de segurança não encontrou fuga de cartas nem jogadas aceites à confiança: o `view()` filtra a mão carta a carta, o lugar do jogador vem do token da ligação e não de um número enviado pelo browser, e a igualdade das cartas a cobrir e a emparelhar é verificada no servidor. Ficaram dois reforços de precaução:

- **O nome é limpo à entrada.** O cliente já escapava tudo o que desenha, mas o nome passa por dezenas de sítios; agora os caracteres de HTML são retirados logo no servidor, para que um descuido futuro não se transforme num problema. Acentos e emojis continuam a passar intactos.
- **Travão de ritmo por ligação.** Cada ligação tem 15 fichas e ganha 10 por segundo; cada ação gasta uma. Jogar depressa à mão nunca lá chega perto, mas um cliente estragado deixa de poder inundar o servidor.

# Rec — gravador de tela local

> Grave a tela inteira com a sua voz, escolha o microfone e baixe o vídeo — sem instalar nada e sem enviar arquivos para servidor.

![Screenshot do projeto](docs/screenshot.png)

<p align="center">
  <img src="docs/mobile.png" alt="Rec no celular, com o botão de gravar e o painel de configurações" width="260" />
</p>

## Sobre

Terceiro projeto do portfólio. O objetivo é provar domínio de APIs de mídia do
navegador — captura de tela, seleção de microfone, mixagem de áudio e geração de
arquivo — mantendo o projeto 100% estático, sem back-end e sem bibliotecas.

Também é uma ferramenta de uso pessoal: dá para gravar tutoriais, demonstrações de
código ou chamadas com o áudio do sistema e o microfone no mesmo vídeo.

## Funcionalidades

- [x] Captura de tela inteira, janela ou aba via `getDisplayMedia`
- [x] Microfone com seletor de dispositivo, teste de nível e mudo durante a gravação
- [x] Áudio do sistema quando o navegador/OS permite (Chrome e Edge)
- [x] Mixagem de microfone + áudio do sistema com Web Audio
- [x] Qualidade (bitrate) e taxa de quadros (30/60 fps)
- [x] Contagem regressiva de 0, 3 ou 5 segundos
- [x] Pausar, retomar e parar; cronômetro e tamanho do arquivo em tempo real
- [x] Preview ao vivo e player do resultado antes de baixar
- [x] Download em MP4 (quando suportado) ou WebM
- [x] Preferências persistidas no `localStorage`
- [x] Atalhos de teclado (`R`, `P`, `M`, `Esc`)
- [x] Estados de permissão, erro e encerramento do compartilhamento
- [x] Responsivo de 320px a 1440px, com foco visível e `aria-live`
- [x] Nenhum upload: o vídeo só existe na memória da aba até o download

## Stack

- HTML5 semântico
- CSS3 (Grid, Flexbox, variáveis, mobile-first)
- JavaScript puro
- APIs do navegador: `getDisplayMedia`, `getUserMedia`, `MediaRecorder`,
  `AudioContext`, `Blob`, `URL.createObjectURL`, `localStorage`

## Como rodar localmente

A captura de tela exige um contexto seguro. `localhost` e HTTPS contam; abrir o
`index.html` direto pelo `file://` pode ser bloqueado pelo navegador. Use um
servidor estático:

```bash
git clone https://github.com/szbradley9/gravador-tela.git
cd gravador-tela

# opção 1 — Python
python -m http.server 5173

# opção 2 — Node
npx serve .
```

Depois abra `http://localhost:5173` no Chrome ou no Edge.

## Decisões técnicas

- **Três fluxos, um arquivo**: o vídeo vem do `getDisplayMedia`, o microfone do
  `getUserMedia` e o áudio do sistema chega junto com a tela. Um `AudioContext`
  soma as fontes em um `MediaStreamDestination`, e o `MediaRecorder` recebe um
  único `MediaStream` com vídeo + áudio mixado.
- **MP4 primeiro, WebM como plano B**: o MediaRecorder do Chromium já gera MP4,
  que é mais amigável para compartilhar. A escolha é feita em tempo de execução
  com `MediaRecorder.isTypeSupported`, com fallback para VP9/VP8 em WebM.
- **Permissão só quando faz sentido**: o app não pede microfone ao abrir. O botão
  “Testar” libera os nomes dos dispositivos (`enumerateDevices` esconde labels
  antes da permissão) e mostra o nível por um `AnalyserNode` sem ecoar o som.
- **Máquina de estados explícita**: `idle → requesting → countdown → recording ⇄
  paused → processing → review`. Cada transição desabilita controles e limpa
  trilhas, inclusive quando a pessoa encerra o compartilhamento pelo navegador.
- **Sem back-end**: o Blob fica em memória e o download usa
  `URL.createObjectURL`. Nada trafega pela rede — o que também simplifica o
  deploy em GitHub Pages.

## Limitações

- Áudio do sistema depende de navegador + sistema operacional. No Chrome/Edge no
  Windows, é preciso marcar “Compartilhar áudio” na janela de escolha da tela.
- Se o som do sistema sair pelos alto-falantes e o microfone estiver ativo, pode
  haver eco. Fones de ouvido resolvem.
- Firefox grava em WebM e pode não oferecer áudio do sistema; Safari tem suporte
  parcial e não captura áudio do sistema.
- O MP4 gerado pelo MediaRecorder é **fragmentado (fMP4)** e não traz a duração
  no cabeçalho. Chrome, Edge e VLC reproduzem normalmente; o player nativo do
  Windows pode não mostrar a duração e, em alguns casos, não tocar o áudio.
  Se isso acontecer, abra no VLC/Edge ou remuxe sem reencodar:
  `ffmpeg -i rec.mp4 -c copy rec-compativel.mp4`.
- O WebM do MediaRecorder também pode não trazer a duração; o comportamento
  varia por player.
- Gravações longas ficam na memória da aba — para sessões muito longas, prefira
  gravar em partes. Conteúdo protegido por DRM aparece preto.
- O vídeo é perdido se a aba for fechada antes do download.

## Acessibilidade

- Navegação completa por teclado e foco visível.
- Status da gravação anunciado com `aria-live="polite"`.
- Rótulos explícitos nos selects, switches e botões de ícone.
- Contraste de texto dentro de WCAG AA no tema escuro.
- Respeito a `prefers-reduced-motion`.

## Deploy

🔗 [Ver online](https://szbradley9.github.io/gravador-tela/)

GitHub Pages, servido por HTTPS (necessário para captura de tela e microfone).

## Licença

MIT.

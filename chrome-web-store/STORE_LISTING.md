# ChessDiff · Chrome Web Store 多语言商品文案

以 listing-copy.json 为文案来源；修改后执行 node scripts/sync_store_copy.mjs --write。默认检查不会改文件。

默认语言 English，另覆盖 Tier 1 多语言商店详情（共 9 种）。安装包包含本地化标题与摘要；详细说明仍需分别在商店后台填写。标题不超过 75 字符，摘要不超过 132 字符，以下长度自动核对。

## English (en)

名称（73/75）：

```text
ChessDiff: Chess.com & Lichess Game Review, Stockfish, Maia & FEN Scanner
```

摘要（126/132）：

```text
Free Chess.com & Lichess game review with Stockfish 19 and Maia. Scan chess diagrams to FEN. Analysis locks during live games.
```

详细说明（可直接粘贴；同 listing-en.txt）：

```text
ChessDiff is a free, open-source chess study tool. Analysis runs locally in your browser and locks automatically during live games.
Review a finished Chess.com or Lichess game to see what Stockfish recommends and what Maia predicts a human would play.

Game review with Stockfish 19 and Maia
Open the Fischer sample and go to 17. Kf1. Black can take a rook on d1, Maia’s first choice at 1900 Elo with the 5M model. Stockfish 19 Lite prefers 17…Be6, the bishop move Fischer played. Try either line on the board. Blue arrows show the engine’s choice and amber arrows show Maia’s candidates. Maia’s percentages estimate how often a player at the selected rating would choose each move.

Free PGN analyzer and mistake practice
Import a PGN, paste a game or open a supported public game link. Follow the evaluation chart to a turning point, then filter key moves by side and move quality. Replay your mistakes from the position before your move. Try a different continuation on the board, ask for a hint or reveal the line.

Share a chess position as a PNG
From a key move in the analysis studio, open Share card to show the position and compare Stockfish’s recommendation with the played move or Maia’s first choice. Copy the image or download a landscape or portrait PNG. The card is generated on your device.

Mistake Bank and Intuition Checkup in the web studio
On chessdiff.com, save intuition traps to a local Mistake Bank and revisit them with spaced practice, wrong-move consequence previews, and direct links back to the original finished game when available. Intuition Checkup looks for patterns across up to 10 recent finished Chess.com or Lichess games. You can also import a PGN with multiple games. Study profiles and reports stay in the browser. Enable optional reminders for a linked profile to see new completed games and open its checkup from the extension popup.

Image to FEN
Found a diagram in an article or a forum post? Open the extension and choose Scan page. Check the pieces and whose turn it is, then correct any square before confirming. Play a move on the recognized board, copy its FEN or open it in the studio. The scanner reads visible static diagrams. A diagram alone may leave castling and en passant rights unclear. You can edit the FEN to supply them.

On-device AI commentary
On supported Chrome installations, opt in to local AI commentary for an English game recap and notes on key moves. Chrome may need to download its model first. Standard review explanations are available without this option.

Local analysis and fair play
Diagram recognition, Stockfish analysis and Maia inference run in your browser. Screenshots stay on your device. Maia downloads the selected model on demand and caches it for reuse. Importing a public game link contacts the chess platform. During live games, ChessDiff disables analysis and clears candidate moves, arrows and heatmaps. Review unlocks when it detects a confirmed finish.

ChessDiff is an independent project. Chess.com and Lichess are supported platforms.

Guide: https://chessdiff.com/guide/
Studio: https://chessdiff.com/analysis/?lang=en
Privacy: https://chessdiff.com/privacy/
Source and support: https://github.com/keluoke/4chess
```

## Español (es)

名称（70/75）：

```text
ChessDiff: Análisis Chess.com y Lichess, Stockfish, Maia y Escáner FEN
```

摘要（120/132）：

```text
Análisis gratis de Chess.com y Lichess con Stockfish 19 y Maia. Escanea diagramas a FEN. Se bloquea en partidas en vivo.
```

详细说明（可直接粘贴；同 listing-es.txt）：

```text
ChessDiff es una herramienta gratuita y de código abierto para estudiar ajedrez. El análisis se ejecuta localmente en tu navegador y se bloquea automáticamente durante partidas en vivo.
Revisa una partida terminada de Chess.com o Lichess para comparar lo que recomienda Stockfish con lo que Maia predice que jugaría un humano.

Análisis de partidas con Stockfish 19 y Maia
Abre la partida de ejemplo de Fischer y ve a 17. Rf1. Las negras pueden capturar una torre en d1, la primera opción de Maia a 1900 Elo con el modelo 5M. Stockfish 19 Lite prefiere 17…Ae6, la jugada que hizo Fischer. Prueba ambas líneas en el tablero. Las flechas azules muestran la elección del módulo y las ámbar las candidatas de Maia.

Analizador PGN gratuito y práctica de errores
Importa un PGN, pega una partida o abre un enlace público compatible. Sigue el gráfico de evaluación hasta el punto de inflexión, filtra jugadas clave y practica tus errores desde la posición anterior.

Comparte una posición como imagen PNG
Desde una jugada clave en el estudio, abre Tarjeta para comparar la recomendación de Stockfish con la jugada realizada o la primera opción de Maia. Genera y descarga tarjetas en formato horizontal o vertical directamente en tu dispositivo.

Banco de errores y Revisión del jugador en chessdiff.com
Guarda trampas intuitivas en tu Banco de errores local y repásalas con práctica espaciada. La Revisión del jugador busca patrones en tus últimas 10 partidas terminadas de Chess.com o Lichess.

Imagen a FEN
¿Encontraste un diagrama en un artículo o publicación? Haz clic en Escanear página, verifica las piezas y el turno, corrige si hace falta y explora la posición en el estudio.

Análisis local y juego limpio
El reconocimiento de diagramas, Stockfish y Maia se ejecutan en tu navegador. Las capturas no se suben. Durante partidas en vivo, ChessDiff desactiva el análisis y limpia flechas y mapas de calor.

Guía: https://chessdiff.com/guide/
Estudio: https://chessdiff.com/analysis/?lang=es
Privacidad: https://chessdiff.com/privacy/
Código fuente: https://github.com/keluoke/4chess
```

## Русский (ru)

名称（67/75）：

```text
ChessDiff: анализ Chess.com и Lichess, Stockfish, Maia и сканер FEN
```

摘要（125/132）：

```text
Бесплатный анализ партий Chess.com и Lichess со Stockfish 19 и Maia. Сканирование диаграмм в FEN. Блокировка в живых партиях.
```

详细说明（可直接粘贴；同 listing-ru.txt）：

```text
ChessDiff — бесплатный инструмент с открытым исходным кодом для изучения шахмат. Анализ выполняется локально в браузере и автоматически блокируется во время живых партий.
Разберите завершённую партию с Chess.com или Lichess, чтобы сравнить рекомендации Stockfish с человеческой интуицией Maia.

Разбор партий со Stockfish 19 и Maia
Откройте пример партии Фишера и перейдите к 17. Крf1. Чёрные могут забрать ладью на d1 — это первый выбор Maia на уровне 1900 Эло с моделью 5M. Stockfish 19 Lite предпочитает 17…Сe6, как сыграл Фишер. Синие стрелки показывают выбор движка, а янтарные — кандидатов Maia.

Бесплатный анализатор PGN и тренировка ошибок
Импортируйте PGN, вставьте партию или откройте поддерживаемую публичную ссылку. Переходите к переломным моментам по графику оценки и повторяйте свои ошибки с позиции до хода.

Карточки позиций в PNG
Создавайте карточки ключевых моментов в формате 16:9 или 3:4 прямо на устройстве, сравнивая выбор Stockfish и Maia.

Банк ошибок и Диагностика игрока на chessdiff.com
Сохраняйте ловушки интуиции в локальный Банк ошибок для интервального повторения и проверяйте до 10 недавних завершённых партий на Chess.com или Lichess.

Изображение в FEN
Нашли диаграмму в статье или посте? Нажмите «Сканировать страницу», проверьте расстановку и очередь хода, при необходимости поправьте и откройте позицию в студии.

Локальный расчёт и честная игра
Распознавание диаграмм, Stockfish и Maia работают в браузере без отправки скриншотов на сервер. Во время активной партии анализ, стрелки и тепловые карты полностью отключаются.

Руководство: https://chessdiff.com/guide/
Студия: https://chessdiff.com/analysis/?lang=ru
Конфиденциальность: https://chessdiff.com/privacy/
Исходный код: https://github.com/keluoke/4chess
```

## Deutsch (de)

名称（69/75）：

```text
ChessDiff: Chess.com & Lichess Analyse, Stockfish, Maia & FEN-Scanner
```

摘要（119/132）：

```text
Kostenlose Chess.com & Lichess Partieanalyse mit Stockfish 19 & Maia. Diagramme zu FEN scannen. Im Live-Spiel gesperrt.
```

详细说明（可直接粘贴；同 listing-de.txt）：

```text
ChessDiff ist ein kostenloses Open-Source-Werkzeug für das Schachstudium. Die Analyse läuft lokal in deinem Browser und wird während laufender Partien automatisch gesperrt.
Überprüfe eine beendete Partie von Chess.com oder Lichess und vergleiche Stockfish-Empfehlungen direkt mit menschlichen Zugprognosen von Maia.

Partieanalyse mit Stockfish 19 und Maia
Öffne die Fischer-Beispielpartie und gehe zu 17. Kf1. Schwarz kann einen Turm auf d1 schlagen — Maias erste Wahl auf 1900 Elo mit dem 5M-Modell. Stockfish 19 Lite bevorzugt 17…Le6, den Zug von Fischer. Blaue Pfeile zeigen die Engine-Wahl, bernsteinfarbene die Maia-Kandidaten.

Kostenloser PGN-Analyzer und Fehlertraining
Importiere PGNs, füge Partien ein oder öffne einen unterstützten öffentlichen Link. Nutze das Bewertungsdiagramm, filtere Schlüsselmomente und spiele eigene Fehler ab der Position vor dem Zug nach.

Positionen als PNG teilen
Erstelle direkt auf deinem Gerät PNG-Karten im Quer- oder Hochformat, um Stockfish mit dem gespielten Zug oder Maias Favoriten zu vergleichen.

Fehlerbank und Spieler-Check auf chessdiff.com
Speichere Intuitionsfallen in deiner lokalen Fehlerbank für gezieltes Training und analysiere Muster über bis zu 10 beendete Partien auf Chess.com oder Lichess.

Bild zu FEN
Diagramm in einem Artikel entdeckt? Klicke auf „Seite scannen“, prüfe Figuren und Zugrecht und öffne die Stellung direkt im Studio.

Lokale Berechnung und Fair Play
Diagrammerkennung, Stockfish und Maia laufen lokal im Browser; Screenshots werden nicht hochgeladen. Während Live-Partien sperrt ChessDiff Analyse, Pfeile und Heatmaps automatisch.

Anleitung: https://chessdiff.com/guide/
Studio: https://chessdiff.com/analysis/?lang=de
Datenschutz: https://chessdiff.com/privacy/
Quellcode: https://github.com/keluoke/4chess
```

## Français (fr)

名称（71/75）：

```text
ChessDiff : Analyse Chess.com & Lichess, Stockfish, Maia et scanner FEN
```

摘要（116/132）：

```text
Analyse gratuite Chess.com & Lichess avec Stockfish 19 et Maia. Scannez des diagrammes en FEN. Verrouillé en partie.
```

详细说明（可直接粘贴；同 listing-fr.txt）：

```text
ChessDiff est un outil gratuit et open source pour étudier les échecs. L’analyse s’exécute localement dans votre navigateur et se verrouille automatiquement pendant les parties en direct.
Analysez une partie terminée sur Chess.com ou Lichess pour comparer les recommandations de Stockfish aux coups humains prédits par Maia.

Analyse de partie avec Stockfish 19 et Maia
Ouvrez l’exemple de Fischer et allez à 17. Rf1. Les Noirs peuvent prendre une tour en d1, premier choix de Maia à 1900 Elo avec le modèle 5M. Stockfish 19 Lite préfère 17…Fe6, le coup joué par Fischer. Les flèches bleues indiquent le choix du moteur et les flèches ambre les candidats de Maia.

Analyseur PGN gratuit et entraînement sur vos erreurs
Importez un PGN, collez une partie ou ouvrez un lien public pris en charge. Suivez le graphique d’évaluation et rejouez vos erreurs depuis la position précédant votre coup.

Partager une position en PNG
Générez localement des cartes PNG en format paysage ou portrait comparant l’avis de Stockfish au coup joué ou au premier choix de Maia.

Banque d’erreurs et Bilan du joueur sur chessdiff.com
Enregistrez les pièges d’intuition dans votre Banque d’erreurs locale et détectez des tendances sur vos 10 dernières parties terminées Chess.com ou Lichess.

Image vers FEN
Repérez un diagramme sur une page web, cliquez sur « Scanner la page », vérifiez les pièces et le trait, puis explorez la position dans le studio.

Analyse locale et fair-play
La reconnaissance, Stockfish et Maia fonctionnent dans votre navigateur sans envoyer de captures d’écran. En partie en direct, l’analyse, les flèches et les cartes thermiques sont désactivées.

Guide : https://chessdiff.com/guide/
Studio : https://chessdiff.com/analysis/?lang=fr
Confidentialité : https://chessdiff.com/privacy/
Code source : https://github.com/keluoke/4chess
```

## Português (Brasil) (pt_BR)

名称（69/75）：

```text
ChessDiff: Análise Chess.com e Lichess, Stockfish, Maia e Scanner FEN
```

摘要（117/132）：

```text
Análise grátis no Chess.com e Lichess com Stockfish 19 e Maia. Converta diagramas em FEN. Bloqueado em jogos ao vivo.
```

详细说明（可直接粘贴；同 listing-pt-BR.txt）：

```text
ChessDiff é uma ferramenta gratuita e de código aberto para estudar xadrez. A análise roda localmente no seu navegador e é bloqueada automaticamente durante partidas ao vivo.
Revise uma partida encerrada do Chess.com ou Lichess para comparar o que o Stockfish recomenda com o que o Maia prevê que um humano jogaria.

Análise de partidas com Stockfish 19 e Maia
Abra o exemplo de Fischer e vá para 17. Rf1. As pretas podem capturar uma torre em d1, a primeira escolha do Maia em 1900 Elo com o modelo 5M. O Stockfish 19 Lite prefere 17…Be6, o lance de Fischer. Setas azuis mostram o motor e setas âmbar os candidatos do Maia.

Analisador PGN gratuito e prática de erros
Importe um PGN, cole uma partida ou abra um link público compatível. Acompanhe o gráfico de avaliação e pratique seus erros a partir da posição anterior ao lance.

Compartilhe uma posição em PNG
Crie cartões PNG em modo paisagem ou retrato diretamente no seu dispositivo comparando Stockfish e Maia.

Banco de erros e Check-up do jogador em chessdiff.com
Salve armadilhas intuitivas no seu Banco de erros local com prática espaçada e analise padrões em até 10 partidas recentes encerradas do Chess.com ou Lichess.

Imagem para FEN
Encontrou um diagrama em um artigo? Clique em Escanear página, confira as peças e a vez de jogar, e explore a posição no estúdio.

Análise local e jogo limpo
O reconhecimento, Stockfish e Maia rodam no navegador sem enviar capturas de tela. Durante partidas ao vivo, o ChessDiff bloqueia análises, setas e mapas de calor.

Guia: https://chessdiff.com/guide/
Estúdio: https://chessdiff.com/analysis/?lang=pt-BR
Privacidade: https://chessdiff.com/privacy/
Código-fonte: https://github.com/keluoke/4chess
```

## Polski (pl)

名称（75/75）：

```text
ChessDiff: Analiza partii Chess.com i Lichess, Stockfish, Maia i skaner FEN
```

摘要（121/132）：

```text
Darmowa analiza partii Chess.com i Lichess ze Stockfish 19 i Maia. Skanuj diagramy do FEN. Blokada w trakcie gry na żywo.
```

详细说明（可直接粘贴；同 listing-pl.txt）：

```text
ChessDiff to darmowe narzędzie open source do nauki szachów. Analiza działa lokalnie w przeglądarce i automatycznie blokuje się podczas partii na żywo.
Przejrzyj zakończoną partię z Chess.com lub Lichess i porównaj rekomendacje Stockfish z przewidywaniami ludzkich posunięć Maia.

Analiza partii ze Stockfish 19 i Maia
Otwórz przykładową partię Fischera i przejdź do 17. Kf1. Czarne mogą zbić wieżę na d1 — to pierwszy wybór Maia przy 1900 Elo w modelu 5M. Stockfish 19 Lite woli 17…Ge6, posunięcie Fischera. Niebieskie strzałki pokazują silnik, a bursztynowe kandydatów Maia.

Darmowy analizator PGN i trening błędów
Importuj PGN, wklej partię lub otwórz obsługiwany link publiczny. Śledź wykres oceny i powtarzaj swoje błędy z pozycji przed wykonaniem ruchu.

Udostępnianie pozycji jako PNG
Twórz lokalnie karty PNG w układzie poziomym lub pionowym, porównując ocenę Stockfish z zagranym posunięciem lub wyborem Maia.

Bank błędów i Przegląd gracza na chessdiff.com
Zapisuj pułapki intuicji w lokalnym Banku błędów i analizuj wzorce w maksymalnie 10 ostatnich zakończonych partiach z Chess.com lub Lichess.

Obraz na FEN
Znalazłeś diagram w artykule? Kliknij Skanuj stronę, sprawdź bierki i stronę na posunięciu, a następnie otwórz pozycję w studiu.

Lokalne obliczenia i fair play
Rozpoznawanie diagramów, Stockfish i Maia działają w przeglądarce bez wysyłania zrzutów ekranu. Podczas partii na żywo ChessDiff wyłącza analizę, strzałki i mapy ciepła.

Przewodnik: https://chessdiff.com/guide/
Studio: https://chessdiff.com/analysis/?lang=pl
Prywatność: https://chessdiff.com/privacy/
Kod źródłowy: https://github.com/keluoke/4chess
```

## Italiano (it)

名称（69/75）：

```text
ChessDiff: Analisi Chess.com e Lichess, Stockfish, Maia e Scanner FEN
```

摘要（127/132）：

```text
Analisi gratuita Chess.com e Lichess con Stockfish 19 e Maia. Scansiona diagrammi in FEN. Bloccata durante le partite dal vivo.
```

详细说明（可直接粘贴；同 listing-it.txt）：

```text
ChessDiff è uno strumento gratuito e open source per studiare gli scacchi. L’analisi viene eseguita localmente nel browser e si blocca automaticamente durante le partite dal vivo.
Rivedi una partita conclusa su Chess.com o Lichess per confrontare i consigli di Stockfish con le mosse umane previste da Maia.

Analisi di partita con Stockfish 19 e Maia
Apri la partita di esempio di Fischer e vai a 17. Rf1. Il Nero può catturare una torre in d1, prima scelta di Maia a 1900 Elo con il modello 5M. Stockfish 19 Lite preferisce 17…Ae6, la mossa giocata da Fischer. Le frecce blu mostrano il motore e quelle ambra i candidati di Maia.

Analizzatore PGN gratuito e pratica sugli errori
Importa un PGN, incolla una partita o apri un link pubblico supportato. Segui il grafico di valutazione e riprova i tuoi errori dalla posizione precedente alla mossa.

Condividi una posizione in PNG
Genera localmente schede PNG in formato orizzontale o verticale confrontando Stockfish con la mossa giocata o la prima scelta di Maia.

Banca degli errori e Check-up giocatore su chessdiff.com
Salva le trappole intuitive nella Banca degli errori locale e analizza fino a 10 partite recenti concluse su Chess.com o Lichess.

Immagine in FEN
Hai trovato un diagramma in un articolo? Clicca su Scansiona pagina, controlla pezzi e tratto e apri la posizione nello studio.

Analisi locale e fair play
Riconoscimento, Stockfish e Maia girano nel browser senza caricare schermate. Durante le partite dal vivo, ChessDiff disattiva analisi, frecce e mappe termiche.

Guida: https://chessdiff.com/guide/
Studio: https://chessdiff.com/analysis/?lang=it
Privacy: https://chessdiff.com/privacy/
Codice sorgente: https://github.com/keluoke/4chess
```

## 简体中文 (zh_CN)

名称（47/75）：

```text
ChessDiff · Chess.com 与 Lichess 免费复盘、双引擎分析与棋图扫描
```

摘要（85/132）：

```text
免费复盘 Chess.com、Lichess 完赛棋局，并排对比 Stockfish 与 Maia 候选。支持棋图转 FEN、近期诊断和错题练习。对局进行中自动锁定分析。
```

详细说明（可直接粘贴；同 listing-zh-CN.txt）：

```text
ChessDiff 提供 Chess.com 和 Lichess 免费完赛复盘。用 Stockfish 查看引擎推荐，用 Maia 了解所选等级分棋手常见的走法。你也可以把网页上的静态棋图扫描成 FEN，再在分析台探索。

引擎建议与人类直觉，并排比较
结合局面评分、候选变化和走法概率，寻找两种选择的分歧。Maia 的百分比表示人类走法预测概率，不是获胜概率，也不能用来认定个人棋力。常见的走法可能存在问题，引擎推荐的走法也可能违背第一直觉。

扫描网页中的棋盘局面
在信息流、文章、论坛或学习图片里看到棋图，点击工具栏弹窗中的“扫描当前页面”即可自动识别并进入互动棋盘。识别失败或需要换一张棋盘时，可以框选重试。检查棋子、方向与行棋方，需要时直接修正局面，再确认分析。

弹窗使用 SF19 Lite 给出最多三条合法引擎分支。你可以点击或拖动棋子探索变化、绘制思考箭头、切换观看视角并复制 FEN。点击“深入探索引擎与直觉的分歧”，把当前局面或个人分支交给 ChessDiff 网页分析工作台，进一步比较 Maia 候选。扫描读取当前可见的静态图片；单张棋图无法恢复完整对局历史，也未必能确定轮到谁走。

复盘已结束的棋局
在受支持的分析台和完赛棋局中，悬浮窗对比人类候选与引擎建议，可用走法箭头和落点概率热力图辅助理解。工作台支持导入 PGN 文件、粘贴 PGN 或 FEN，以及受支持的公开对局链接。整局复盘提供精度得分、优劣走势图、记谱与妙手／俗手等关键步；只有一个局面时不显示整局精度或棋局走势图。

分享局面卡片（PNG）
在工作台的关键着法上打开“分享卡片”，对比 Stockfish 推荐与实战着法或 Maia 直觉首选。卡片在本地生成，支持直接复制图片或下载横版、竖版 PNG。

近期诊断与错题重练
在 chessdiff.com 的工作台，可按档案绑定公开棋手账号，诊断最近最多 10 盘完赛棋，也可导入多局 PGN。将直觉陷阱存进本地错题本，按间隔重复重练，重走实战错着时会演示后果变化，并可一键回看原局错着前局面。为档案开启新局提醒后，在扩展图标看到红点即可直接打开对应档案的诊断。

浏览器端 AI 复盘点评（可选）
在支持的 Chrome 环境中，可选择开启本地 AI 点评，获取英文整局总结与关键步注释；不启用时标准复盘说明同样完整可用。

自由探索与统一设置
在分析棋盘上走棋形成个人分支，用键盘回看、右键拖动画箭头，查看简洁的候选谱。支持九种语言、浅深主题、直觉等级分，以及 Maia-3 5M、23M、79M 三档模型。弹窗和悬浮窗使用 SF19 Lite；SF19 标准版是独立网页版的可选项。大模型首次下载更大、计算更慢。设置可保存，并与同一 Chrome 配置中的 ChessDiff 分析工作台同步。

本地计算与公平竞技
识别和引擎推理在浏览器中完成，截图不上传。模型按需下载并可本地缓存；导入公开对局会请求相应棋类平台，进入工作台时会在浏览器内传递所选棋谱或局面。具体存储和网络行为见隐私政策。

用于学习与赛后复盘。实时对局期间锁定引擎分析、候选走法、箭头与热力图；无法确认安全的互动棋局和实时直播保持锁定。本项目独立开发，与棋类平台或引擎原作者无官方隶属关系。

使用指南与署名：https://chessdiff.com/guide/
分析工作台：https://chessdiff.com/analysis/
隐私政策：https://chessdiff.com/privacy/
开源与问题反馈：https://github.com/keluoke/4chess
维护者：keluoke
```

## 搜索展示与提交

英文标题覆盖完赛复盘、支持的平台与识图入口。详情用 Fischer 的实战局面说明引擎与人类候选的区别，并说明分享卡片、网页错题本、直觉体检和本地 AI 点评的使用方式。

- 各语言分别在 Chrome Web Store 后台对应区域填写；不把多个长说明拼成同一语言页面。
- 英文截图顺序、30 秒演示与发布草稿见 [英文商店素材](english/README.md)。
- 单一用途说明、权限理由与 Website Content 数据披露使用 [SUBMISSION_CHECKLIST.md](SUBMISSION_CHECKLIST.md)。
- 隐私政策：https://chessdiff.com/privacy/；指南：https://chessdiff.com/guide/。
- 本地文件更新不等于后台商品详情已提交或通过审核。

依据：[Chrome 商店文案指南](https://developer.chrome.com/docs/webstore/best-listing)、[商品信息与关键词规范](https://developer.chrome.com/docs/webstore/program-policies/listing-requirements/)、[Manifest 字段限制](https://developer.chrome.com/docs/extensions/reference/manifest)。

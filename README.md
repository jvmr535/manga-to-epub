<p align="center">
  <img src="app/frontend/public/favicon.svg" width="96" alt="Mangá to EPUB" />
</p>

<h1 align="center">Mangá to EPUB</h1>

<p align="center">
  Busque mangás, baixe volumes ou capítulos e gere arquivos <strong>EPUB 3</strong> com metadados completos e organização estilo <strong>Calibre</strong>, prontos para qualquer leitor digital.
</p>

<p align="center">
  <img alt="Go" src="https://img.shields.io/badge/Go-1.25+-00ADD8?logo=go&logoColor=white" />
  <img alt="React" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black" />
  <img alt="EPUB 3" src="https://img.shields.io/badge/Formato-EPUB%203-e0483e" />
  <img alt="Licença" src="https://img.shields.io/badge/Licença-MIT-f6f0e4" />
</p>

---

### Como funciona

O **Mangá to EPUB** é uma aplicação web local (backend em **Go** + frontend em **React / TanStack Start**) que consome diretamente a **API pública oficial do MangaDex** (`https://api.mangadex.org`) via HTTP simples — sem cookies de navegador, sem Cloudflare, sem captcha e sem navegador headless.

1. **Busca visual com capas:** pesquise na tela inicial e navegue pelos resultados em grade estilo *tankōbon* (capa, status, ano e demografia).
2. **Download resiliente e paralelo:**
   - Busca capítulos em **`pt-BR`** (com fallback automático para **`en`** quando não há tradução em português).
   - Deduplica scanlations mantendo automaticamente a versão com mais páginas.
   - Baixa **3 capítulos em paralelo** por volume (e até **2 páginas simultâneas** por capítulo).
   - **Retry inteligente:** em erros **`429` (`Too Many Requests`)**, aguarda **30s** antes de tentar novamente; em outros erros, aguarda **20s** (até **+2 tentativas**, 3 no total).
   - **Fila final de repescagem:** capítulos que ainda falharem nas 3 tentativas vão para uma passada final sequencial ao término da fila principal.
   - **Mangás em andamento:** detecta automaticamente volumes oficiais e capítulos avulsos (sem volume), permitindo baixar os volumes em **`Volumes/`** e os avulsos em **`Issues/`** com um clique.
3. **Geração automática de EPUB 3 + limpeza automática:**
   - Cada EPUB é montado somente depois que todos os capítulos do volume/capítulo terminam de baixar, garantindo a ordem exata.
   - Após gerar o EPUB com sucesso, as **pastas temporárias de imagens são apagadas automaticamente** (mantendo apenas os `.epub` finais).
   - Layout fixo (`pre-paginated`) com dimensões reais de cada imagem no `viewport`.
   - Direção de leitura padrão **esquerda → direita (`ltr`)**, com opção para trocar para **direita → esquerda (`rtl`)**.
   - Metadados completos embutidos no `OEBPS/content.opf`: título, autor(es), artista(s), sinopse, ano, tags/gêneros, idioma, editora, série e índice (`belongs-to-collection` + `calibre:series` / `calibre:series_index`).
   - Índice navegável EPUB 3 (`nav.xhtml`) e fallback EPUB 2 (`toc.ncx`).
4. **Arquivamento limpo (pronto para Send to Kindle / leitores digitais):**

   ```text
   Downloads/
   └── Nome do Autor/
       └── Nome da Obra (em inglês)/
           ├── Volumes/
           │   ├── NOME DO MANGÁ VOL.01 - Nome do Autor.epub
           │   └── NOME DO MANGÁ VOL.02 - Nome do Autor.epub
           └── Issues/
               ├── NOME DO MANGÁ CAP.01 - Nome do Autor.epub
               └── NOME DO MANGÁ CAP.02 - Nome do Autor.epub
   ```
5. **Biblioteca e Sincronização via SQLite:**
   - A tela **Biblioteca** lista todas as obras indexadas no banco SQLite local (`~/.meumanga/meumanga.db`), sem varrer o disco a cada abertura de página.
   - O botão **Sincronizar** reescaneia `<Pasta de Downloads>/<Autor>/<Obra>/{Volumes,Issues}/*.epub` do zero e reescreve o SQLite.
   - Detecta e destaca automaticamente **volumes faltantes** (ex.: `Faltando: VOL. 3, 4, 5`).
   - Na tela de **Downloads**, os cards mostram badges precisos (**`Baixando`**, **`Na fila`**, **`Baixado`**, **`Erro`**), checkboxes de seleção (`Selecionar todos` + seleção individual) e link clicável para abrir a página da obra durante o download.

---

### Requisitos

- [Go](https://go.dev/dl/) 1.25+
- [Node.js](https://nodejs.org/)
- [Bun](https://bun.sh/)

---

### Como usar

```bash
git clone https://github.com/jvmr535/manga-to-epub.git
cd manga-to-epub
make
```

O `make` verifica/instala as dependências, compila o frontend, sobe backend (`:8080`) e frontend (`:3000`) e abre o navegador automaticamente.

### Comandos disponíveis

| Comando | O que faz |
|---|---|
| `make` / `make start` | Compila e sobe backend + frontend em `http://localhost:3000` |
| `make localhost` / `make dev` | Sobe em modo de desenvolvimento com hot-reload (Vite HMR) |
| `make stop` | Encerra os processos e libera as portas `8080` e `3000` |
| `make test` | Roda os testes do backend |
| `make check` | Verifica tipos TypeScript do frontend (`tsc --noEmit`) |

### Variáveis de ambiente opcionais

| Variável | Padrão | Descrição |
|---|---|---|
| `MM_ADDR` | `:8080` | Endereço/porta do backend Go |
| `MM_DOWNLOAD_DIR` | `~/Downloads` | Pasta raiz dos downloads e da biblioteca |
| `MM_DATA_DIR` | `~/.meumanga` | Pasta do banco SQLite (histórico, montagens, índice da biblioteca e preferências) |
| `MM_CHAPTER_DELAY_MS` | `0` | Delay opcional em ms entre capítulos no modo sequencial |
| `MM_HISTORY_RETENTION_DAYS` | `30` | Dias de retenção do histórico (`0` = manter para sempre) |

---

### Autor

Desenvolvido e mantido por **João Rosa**. Distribuído sob a licença [MIT](LICENSE).

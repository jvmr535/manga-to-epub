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

O **Mangá to EPUB** é uma aplicação web local (backend em **Go** + frontend em **React / TanStack Start**) que consome diretamente a **API pública oficial do MangaDex** (`https://api.mangadex.org`) via HTTP simples — sem precisar de cookies de navegador, sem Cloudflare, sem captcha e sem navegador headless.

1. **Busca com capas:** digite o nome da obra na tela inicial e navegue pelos resultados em grade visual com capa, status, ano e demografia.
2. **Download inteligente de capítulos e volumes:**
   - Busca capítulos em **`pt-BR`** (com fallback automático para **`en`** quando não há tradução em português).
   - Deduplica scanlations mantendo automaticamente a versão com mais páginas.
   - **Por volume:** os capítulos dentro do mesmo volume são baixados em **paralelo** e, ao concluir cada volume, há um intervalo de **15 segundos** antes de iniciar o próximo.
   - **Por capítulo:** os capítulos são baixados de forma **sequencial** com intervalo de **5 segundos** entre eles.
   - O botão **Baixar todos** enfileira todos os volumes respeitando esses intervalos para evitar `429 Too Many Requests`.
3. **Geração automática de EPUB 3 (padrão Calibre):**
   - Cada EPUB é gerado somente depois que todos os capítulos do volume/capítulo terminam de baixar, garantindo a ordem exata.
   - Layout fixo (`pre-paginated`) com dimensões reais de cada imagem no `viewport`.
   - Sentido de leitura padrão **esquerda → direita (`ltr`)**, com opção para trocar para **direita → esquerda (`rtl`)**.
   - Metadados completos embutidos no `OEBPS/content.opf`: título, autor(es), artista(s), sinopse, ano, tags/gêneros, idioma, editora, série e índice (`belongs-to-collection` + `calibre:series` / `calibre:series_index`).
   - Índice navegável em EPUB 3 (`nav.xhtml`) e fallback EPUB 2 (`toc.ncx`).
4. **Arquivamento no formato Calibre:**
   Os EPUBs são salvos diretamente na sua pasta de downloads seguindo a estrutura:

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
5. **Indicadores em tempo real e Biblioteca:**
   - Barra de progresso ao vivo em **Downloads** e badge compacto no cabeçalho global.
   - Painel visual de erros recentes quando algum capítulo falha, com opção de **Refazer o que faltou**.
   - Tela **Biblioteca** para visualizar obras baixadas, editar capas/páginas/volumes e exportar EPUBs novamente sob demanda (um `metadata.json` é mantido na pasta da obra para preservar os metadados).

---

### Requisitos

- [Go](https://go.dev/dl/) 1.25+
- [Node.js](https://nodejs.org/)
- [Bun](https://bun.sh/)

---

### Como usar

```bash
git clone <url-do-seu-fork>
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
| `MM_DATA_DIR` | `~/.meumanga` | Pasta do banco SQLite (histórico, montagens e preferências) |
| `MM_CHAPTER_DELAY_MS` | `5000` | Delay em ms entre capítulos no modo sequencial |
| `MM_HISTORY_RETENTION_DAYS` | `30` | Dias de retenção do histórico (`0` = manter para sempre) |

---

### Autor

Desenvolvido e mantido por **João Rosa**. Distribuído sob a licença [MIT](LICENSE).

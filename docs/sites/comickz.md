# ComickZ (`comickz.co.uk`)

Adapter implementado em [`app/backend/internal/adapter/comickz/comickz.go`](../../app/backend/internal/adapter/comickz/comickz.go).

## Endpoints utilizados

- **Busca:** `GET https://comickz.co.uk/api/search?q=<query>&limit=40`
  - Filtra preferencialmente obras cujo `lang_list` inclui o idioma selecionado (`pt-br` ou `en`).
- **Metadados da obra:** `GET https://comickz.co.uk/comic/<slug>`
  - Lê o JSON embutido em `<script type="application/json" id="comic-data">` para extrair autores, artistas, gêneros, sinopse, capa, ano e status.
- **Lista de capítulos:** `GET https://comickz.co.uk/api/comics/<slug>/chapter-list?lang=<pt-br|en>&chapOrder=asc&langSettings[]=en&langSettings[]=pt-br&page=<n>`
  - Pagina até `pagination.last_page`, deduplica por número do capítulo (priorizando maior `up_count` e `updated_at` mais recente) e preenche `Volume` quando `vol` está presente.
  - Se `pt-br` não retornar capítulos, faz fallback automático para `en`.
- **Download do capítulo:** `GET https://comickz.co.uk/api/comics/<slug>/<hid>-chapter-<chap>-<lang>/download`
  - Requer header `Authorization: Bearer <token>`.
  - Retorna JSON com `images[]` (URLs diretas `.webp` baixadas em paralelo por 2 workers), com fallback para extração de `.zip` caso a resposta seja um arquivo compactado (`Content-Type: application/zip` ou assinatura `PK`).

## Capas / Proxy de imagem

Os servidores de imagem do ComickZ (`*.comicknew.pictures`) exigem `Referer: https://comickz.co.uk/` e retornam HTTP `403` quando carregados diretamente de `http://localhost:3000`.

Por isso, o frontend usa `thumbSrc('comickz', url)` apontando para o proxy restrito no backend:

```text
GET /api/image?source=comickz&url=<encoded-url>
```

O endpoint permite apenas os hosts `comickz.co.uk` / `*.comickz.co.uk` e `comicknew.pictures` / `*.comicknew.pictures`, adiciona o header `Referer` e aplica cache de 24h (`Cache-Control: public, max-age=86400`).

## Autenticação (Token)

Nunca salve tokens no código ou no repositório. Configure o token localmente por uma das duas opções:

1. **Pela interface:** na página inicial, selecione **ComickZ** e clique em **Configurar token** (salvo apenas no SQLite local em `~/.manga-to-epub/manga-to-epub.db`).
2. **Por variável de ambiente:** `MM_COMICKZ_TOKEN="<seu-jwt>"`.

A rota `GET /api/settings` retorna apenas `comickzTokenConfigured: boolean`, sem expor o valor do token.

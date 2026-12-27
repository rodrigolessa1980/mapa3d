# Mapa tático ao vivo

Sala fechada por senha. Quem apresenta risca, e o time vê na hora. Quem apresenta pode deixar outra pessoa riscar.

Nenhum mapa vai junto com o código. Quem apresenta abre o próprio arquivo (GLB, ZIP ou imagem, até 16 MB) dentro da sala, e só quem tem a senha consegue baixá-lo.

## Publicar na Vercel

1. Em https://vercel.com/new, importe este repositório como um projeto novo. Não precisa mudar nenhuma opção de build.
2. No projeto, abra **Storage** e conecte um banco **Upstash for Redis** (plano gratuito). Isso deve criar a variável `REDIS_URL` ou `KV_URL`. Se não aparecer nenhuma das duas, copie o endereço que começa com `rediss://` para uma variável `REDIS_URL`.
3. Em **Settings > Environment Variables**, crie duas senhas diferentes e longas:
   - `SENHA_APRESENTADOR`: só para quem risca e troca o mapa.
   - `SENHA_TIME`: para quem assiste.
4. Em **Deployments**, faça um novo deploy para as variáveis valerem.

Trocar uma das senhas (e fazer novo deploy) desconecta todo mundo.

## Chamar pelo site atual

Um link para o endereço da sala é o jeito mais simples. Para mostrar a sala dentro de uma página do seu site:

- em `vercel.json`, troque `frame-ancestors 'self'` por `frame-ancestors 'self' https://seu-site.com`;
- no site, use `<iframe src="https://endereco-da-sala" allow="fullscreen" style="width:100%;height:90vh;border:0"></iframe>`.

## Rodar neste computador

Com um Redis local: `npm install` e depois `npm run local`, com `REDIS_URL`, `SENHA_TIME` e `SENHA_APRESENTADOR` definidas.

## Como funciona

- `mapa/`: o mapa tático. `cliente/`: a parte da sala no navegador. `montar.mjs` junta os dois em `public/`.
- `api/entrar.mjs` confere a senha, `api/mapa.mjs` guarda e entrega o arquivo, `api/ws.mjs` transmite os riscos por WebSocket.
- O Redis guarda os riscos, o arquivo do mapa e quem está na sala. A Vercel encerra cada conexão em até 5 minutos no plano gratuito, e a página reconecta sozinha sem perder riscos.

# Mapa tático ao vivo

Sala fechada. Quem apresenta risca, e quem foi aprovado vê na hora.

- **Quem conduz:** a primeira pessoa que entrar com a senha de apresentador. Ela aprova, recusa e remove pessoas, e pode deixar alguém riscar.
- **Quem espera** não recebe nem os riscos nem o arquivo do mapa. A regra é conferida no servidor.
- **Se quem conduz cair,** a sala continua para quem já estava, e os novos esperam. O lugar fica guardado por 90 segundos e só passa para outra pessoa que também tenha a senha de apresentador. Ela também pode clicar em "Assumir a sala".
- **Encerrar treino:** quem conduz tira todo mundo da sala, inclusive a si, e apaga a jogada. As entradas antigas deixam de valer. O mapa e os nomes dos locais ficam.
- Uma aprovação vale até 24 horas depois da última decisão. Quem é removido sai na hora, mas pode ter guardado o que já viu.

Nenhum mapa vai junto com o código. Quem apresenta abre o próprio arquivo (GLB, ZIP ou imagem, até 16 MB) dentro da sala uma única vez. Ele fica guardado no Redis, sem prazo, até alguém que conduz abrir outro. Só quem foi aprovado consegue baixá-lo. O autor e a licença escritos no arquivo aparecem no topo da página.

## Publicar na Vercel

1. Em https://vercel.com/new, importe este repositório como um projeto novo. Não precisa mudar nenhuma opção de build.
2. No projeto, abra **Storage** e conecte um banco **Upstash for Redis** (plano gratuito). Isso deve criar a variável `REDIS_URL` ou `KV_URL`. Se não aparecer nenhuma das duas, copie o endereço que começa com `rediss://` para uma variável `REDIS_URL`.
3. Em **Settings > Environment Variables**, crie as senhas. A de apresentador deve ser longa, porque ela controla a sala:
   - `SENHA_APRESENTADOR`: só para quem risca e troca o mapa.
   - `SENHA_TIME`: para o time pedir para entrar. Deixa de valer quando `SEGREDO_SITE` existe (veja abaixo).
4. Em **Deployments**, faça um novo deploy para as variáveis valerem. Enquanto faltar alguma, a tela de entrada diz o nome dela.

Trocar uma das senhas (e fazer novo deploy) desconecta todo mundo.

### A mesma senha para todos

Crie `SENHA_TIME` e `APRESENTADOR`, com o nome de quem conduz a sala. `SENHA_APRESENTADOR` pode ficar de fora ou ter o mesmo valor. Quem entrar com esse nome e a senha conduz a sala; os outros nomes nunca conduzem.

Isso é mais fraco do que duas senhas: qualquer pessoa que saiba a senha e o nome pode conduzir a sala quando ela estiver vazia. Enquanto alguém conduz, uma segunda pessoa com o mesmo nome fica na espera como as outras, e "Assumir a sala" não aparece. Se quem conduz fechar a página, o lugar vaga em cerca de 2 minutos.

Com senhas diferentes, `APRESENTADOR` é opcional. Se existir, a senha de apresentador só vale para esse nome.

### Só alguns nomes

Crie também a variável `USUARIOS` com os nomes separados por vírgula, como `ana,beto,caio`. Com ela, a senha do time só vale para esses nomes, com maiúsculas ou minúsculas. Ela é o ponto de partida: quem conduz adiciona e tira nomes dentro da sala, em **Ao vivo**, e isso vale na hora, sem novo deploy. O que foi mudado na sala vale mais do que a variável.

A senha é a mesma para todos, então ela não prova quem é quem. Se dois pedidos usarem o mesmo nome, a sala avisa quem conduz. Não há limite de tentativas de senha: a aprovação de quem conduz é o que protege a sala, e por isso a senha de apresentador deve ser longa e diferente da do time.

## Chamar pelo site atual

Um link para o endereço da sala é o jeito mais simples. Para mostrar a sala dentro de uma página do seu site:

- em `vercel.json`, troque `frame-ancestors 'self'` por `frame-ancestors 'self' https://seu-site.com`;
- no site, use `<iframe src="https://endereco-da-sala" allow="fullscreen" style="width:100%;height:90vh;border:0"></iframe>`.

## Entrada só para membros do site

Com isto, a lista de membros fica só no seu site, e ninguém precisa de senha do time.

1. Gere um segredo longo, por exemplo com `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
2. Crie a variável `SEGREDO_SITE` com o mesmo valor nos dois projetos da Vercel: o deste mapa e o do site. Ela nunca pode ir para o código nem para o navegador.
3. No **servidor** do site, depois de confirmar que a pessoa está logada e é membro, gere um bilhete a cada abertura da página:

```js
import crypto from 'node:crypto';

export function bilheteDoMapa(membro) {
  const corpo = Buffer.from(JSON.stringify({
    id: String(membro.id),        // número fixo do membro
    nome: membro.nome,
    ate: Date.now() + 2 * 60_000, // vence em 2 minutos (o máximo aceito é 5)
  })).toString('base64url');
  const marca = crypto.createHmac('sha256', process.env.SEGREDO_SITE).update(corpo).digest('base64url');
  return `${corpo}.${marca}`;
}
```

4. Abra o mapa com o bilhete depois do `#`: `https://endereco-da-sala/#bilhete=...`, em um link ou no `iframe` acima.

Cada bilhete vale uma vez. O membro ainda passa pela aprovação de quem conduz a sala. Quem sai da lista do site não consegue mais entrar, mas uma entrada já feita vale por até 4 horas, a menos que quem conduz remova a pessoa.

## Rodar neste computador

Com um Redis local: `npm install` e depois `npm run local`, com `REDIS_URL`, `SENHA_TIME` e `SENHA_APRESENTADOR` definidas.

## Como funciona

- `mapa/`: o mapa tático. `cliente/`: a parte da sala no navegador. `montar.mjs` junta os dois em `public/`.
- `api/entrar.mjs` confere a senha ou o bilhete do site, `api/mapa.mjs` guarda e entrega o arquivo, `api/ws.mjs` transmite os riscos por WebSocket.
- O Redis guarda os riscos, o arquivo do mapa e quem está na sala. A Vercel encerra cada conexão em até 5 minutos no plano gratuito, e a página reconecta sozinha sem perder riscos.

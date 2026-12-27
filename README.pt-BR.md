# halfsaved

Rode seu app Node.js e veja o que ele gravou fora das transações do PostgreSQL.

[![CI](https://github.com/marden-melo/halfsaved/actions/workflows/ci.yml/badge.svg)](https://github.com/marden-melo/halfsaved/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/halfsaved)](https://www.npmjs.com/package/halfsaved)

[English](https://github.com/marden-melo/halfsaved/blob/main/README.md)

```ts
await prisma.$transaction(async (tx) => {
  await tx.order.create({ data: order })
  await addPoints(customer) // usa prisma, e não tx
  await charge(card) // falha
})
```

O pedido é desfeito e os pontos ficam. Basta uma função que não recebe o `tx`. Os tipos não reclamam e os testes passam, porque o erro só aparece quando algo falha. Acontece também com quem toma cuidado: [o Cal.com teve um](https://github.com/calcom/cal.diy/issues/30085).

O halfsaved roda seu app ou seus testes e mostra cada caso, com a linha:

```sh
npx halfsaved -- npm test
```

Esta é [uma loja pequena](https://github.com/marden-melo/halfsaved/blob/main/examples/shop.js) que vende para três pessoas:

```
$ npx halfsaved -- node examples/shop.js
Not sold: the card was refused
Thank you, bia!
Thank you, caio!

halfsaved  Node.js 22.24.0, 3 transactions

Written outside of the transaction
  transaction at examples/database.js:8, called from examples/shop.js:8
    INSERT shop_points  examples/database.js:21, called from examples/shop.js:10  stayed after the transaction was undone

The commit saved nothing
  transaction at examples/database.js:8, called from examples/shop.js:17
    error 23505  examples/shop.js:19, called from examples/database.js:9
```

A saída é real. A primeira pessoa tem pontos de um pedido que não existe. A terceira leu "obrigado", e o pedido dela não está no banco.

Nada muda no seu código, e funciona com o que você já usa: Prisma 7, Drizzle, Kysely, Knex, TypeORM, Sequelize, `pg` e `postgres`.

## O que ele encontra

**Gravado fora da transação** (`Written outside of the transaction`). Uma gravação que aconteceu por causa do código de dentro de uma transação, mas em outra conexão. Ela é salva na hora e fica, mesmo que a transação seja desfeita. Quando isso aconteceu durante a execução, a linha avisa. A culpa também pode ser da biblioteca: no Prisma 7.10, [`tx.$transaction([...])`](https://github.com/prisma/orm/issues/30755) roda fora do `tx`, e o halfsaved mostra.

**O commit não salvou nada** (`The commit saved nothing`). Depois de qualquer erro, o PostgreSQL recusa o resto da transação. Se o seu código ignora o erro e faz o commit, o PostgreSQL responde `ROLLBACK`, e o `pg` não trata isso como erro. O halfsaved mostra o primeiro erro, que é o que você precisa corrigir. Os códigos estão [no manual do PostgreSQL](https://www.postgresql.org/docs/current/errcodes-appendix.html).

**Nunca respondido** (`Never answered`). O que está fora pode esperar para sempre pela própria transação: por uma linha que ela travou, ou por uma conexão, quando todas as do pool estão em transações. O app só para, sem nenhum erro. Este é esse caso, com Prisma e um pool de 4:

```
Never answered, in the middle of a transaction
  transaction at clients.mjs:204
    a second connection  clients.mjs:145, called from clients.mjs:209  4 times
```

**Lido fora da transação** (`Read outside of the transaction`). Uma leitura que não vê o que a transação acabou de gravar. Muitas vezes é de propósito, então ela aparece e não falha, a menos que você use `--strict`.

## Como corrigir

Passe a transação para quem precisa dela:

```ts
async function addPoints(customer: string, db: Prisma.TransactionClient = prisma) {
  await db.points.create({ data: { customer, points: 10 } })
}
```

Ou leve a chamada para depois do commit, se ela não precisa ser desfeita.

Algumas gravações ficam fora de propósito, como uma auditoria que precisa continuar lá depois de um erro. Aceite pelo nome da tabela ou do arquivo:

```sh
npx halfsaved --allow audit_log --allow src/jobs/queue.ts -- npm test
```

## Para não voltar

O halfsaved termina com 1 quando encontra um problema, então pode rodar seus testes no CI no lugar do comando de sempre.

| Opção            |                                                                                  |
| ---------------- | -------------------------------------------------------------------------------- |
| `--allow <nome>` | Uma tabela, ou um arquivo do app, que pode ser usado fora. Pode repetir          |
| `--strict`       | Falha também pelo que só é lido fora                                             |
| `--json`         | Mostra o relatório em JSON. O que o seu comando escreve vai para a saída de erro |

| Código de saída | Significado                                                                   |
| --------------- | ----------------------------------------------------------------------------- |
| `0`             | Nenhum problema encontrado                                                    |
| `1`             | Há um problema                                                                |
| `2`             | Não viu nenhuma conexão com o PostgreSQL, ou não pôde observar algum processo |

Se o seu comando falha, o código de saída dele é mantido.

## Como ele sabe

Ele lê o que passa pelas conexões com o PostgreSQL, então vê o que o banco recebeu de verdade, seja qual for a biblioteca. E segue cada promise a partir da resposta ao `BEGIN`. Uma consulta só é acusada se começou por causa dessa resposta, com a transação aberta, em outra conexão.

Por isso, outra requisição que grava ao mesmo tempo não é acusada, nem um `Promise.all` com uma transação e outra coisa ao lado. Os testes rodam 40 transações ao mesmo tempo com cada biblioteca, junto com outras 80 gravações, e esperam silêncio. Depois, 10 de 40 esquecem a transação, e ele tem que achar essas 10 e nenhuma outra ([o `postgres` 3 é uma exceção](#limites)).

Uma regra de lint lê o código. O Biome tem [uma para o Drizzle](https://github.com/biomejs/biome/pull/12947), que acha o `db` escrito dentro da função da transação, antes de rodar qualquer coisa. O halfsaved acha também dentro das funções que ela chama, em outros arquivos e em bibliotecas, desde que o código rode. Os dois combinam bem.

## Testado com

| Biblioteca               | Versão            |
| ------------------------ | ----------------- |
| `pg`                     | 8.23              |
| `postgres`               | 4.4 e 3.4         |
| Prisma, com `adapter-pg` | 7.10              |
| Drizzle                  | 0.45, com os dois |
| Kysely                   | 0.29              |
| Knex                     | 3.3               |
| TypeORM                  | 1.1               |
| Sequelize                | 6.37              |

Também com Next.js 16.5 (`next dev` e `next start`), Vitest 5.1, Jest 30.5 e tsx, com e sem TLS, no Linux com Node.js 22.18, 24 e 26.

<a id="limites"></a>

## Limites

- **Só vê o código que roda.** Um caminho sem teste não aparece no relatório.
- **Só PostgreSQL, e só conexões feitas pelo Node.js.** O Prisma sem um driver adapter se conecta por um programa próprio, e drivers como o da Neon usam HTTP ou WebSocket. Se não houve conexão para ver, ele avisa e termina com 2.
- **Com o `postgres` 3, ele pode perder alguns** quando todas as conexões estão ocupadas: ele pode enviar juntas as consultas de várias requisições, e ninguém sabe mais quem pediu cada uma. Isso fica de fora, em vez de virar um palpite.
- **Uma conexão que nunca chega** só é vista no pool do `pg`, usado por Prisma, Drizzle, Kysely e TypeORM. Knex, Sequelize e `postgres` têm o seu próprio.
- **Mostra uma tabela por comando**, e uma função chamada com `SELECT` pode gravar sem que ele saiba.
- **Um processo não é observado** se um script substitui `NODE_OPTIONS` ou se ele começa com um ambiente sem essa variável. O relatório lista esses em `Not watched`.
- **Deixa o app mais lento**, então use em desenvolvimento e em testes. Em um banco local, uma transação com 5 consultas passou de 0,4 para 1 ms.

O relatório tem tabelas, linhas e códigos de erro. Valores, registros e o texto das consultas nunca são escritos, e nada é enviado a lugar nenhum.

Precisa do Node.js 22.18 ou mais novo e não tem dependências.

## Como contribuir

O [CONTRIBUTING.md](https://github.com/marden-melo/halfsaved/blob/main/CONTRIBUTING.md) mostra onde fica cada coisa. Se o halfsaved acusar uma consulta que está na transação dela, abra uma issue: esse é o erro que mais importa aqui.

## Apoio

O halfsaved é gratuito e vai continuar gratuito. Se ele ajudou você, dá para [apoiar pelo GitHub Sponsors](https://github.com/sponsors/marden-melo), de qualquer país, ou [pelo Mercado Pago](https://link.mercadopago.com.br/hangup), se você está no Brasil.

## Licença

[MIT](https://github.com/marden-melo/halfsaved/blob/main/LICENSE)

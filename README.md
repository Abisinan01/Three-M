# Three-M: Make, Manage, Multiply Money

A personal finance platform for the Indian market. Users track spending, invest in mutual funds
and SIPs, trade stocks in a simulated market and see all of it in one portfolio, with a chat
assistant that can answer questions about it.

**Trading is simulated.** Prices and NAVs come from real market data providers, but buy, sell and
SIP orders are filled inside the app against the user's wallet. No order is sent to a broker or an
exchange. Real order routing needs a licensed broker API, and none was available on a free tier.

## Features

| Area | What it does |
| --- | --- |
| Accounts | Email sign-up with OTP, Google login, TOTP two-factor, KYC with admin review |
| Wallet | Stripe top-ups confirmed by webhook, transaction history |
| Stocks | Live prices, candles, watchlist, market and limit orders, stop loss and take profit |
| Mutual funds | Lump-sum and SIP investments, units allotted at the applicable NAV, redemption |
| Portfolio | Holdings, profit and loss, XIRR, growth projection |
| Algo trading | RSI and moving-average strategies that raise buy and sell signals |
| Expenses | Income and expense tracking, budget plan, analytics |
| Assistant | Chat agents for portfolio, trading and general finance questions |
| Admin | Users, KYC, stocks, funds, SIP monitoring, plans, transactions |

## Tech stack

- **Backend:** Node.js, TypeScript, Express 5, InversifyJS, MongoDB (Mongoose), Redis, BullMQ, Socket.IO
- **Frontend:** React 18, Vite, TanStack Router and Query, Zustand, Tailwind CSS, Lightweight Charts, Recharts
- **Assistant:** LangChain and LangGraph, Groq, Pinecone, Ollama embeddings
- **Services:** Stripe, Cloudinary, Google OAuth, Finnhub, Yahoo Finance
- **Delivery:** Docker, nginx, AWS EC2, Vercel, GitHub Actions

## Architecture

```mermaid
flowchart LR
    Browser[React app on Vercel] -->|HTTPS, WebSocket| Nginx
    subgraph EC2
        Nginx --> API[Express API and workers]
        API --> Redis[(Redis: cache, OTP, queues)]
    end
    API --> Mongo[(MongoDB replica set)]
    API --> Stripe
    API --> Market[Market data and NAV providers]
    API --> LLM[Groq and Pinecone]
```

The server is split into layers:

```
server/src
├── domain           entities, value objects, domain services
├── application      use cases, DTOs, repository and service interfaces
├── infrastructure   MongoDB, Redis, queues, schedulers, external providers
├── presentation     HTTP routes, controllers, middleware, WebSocket
└── shared           constants, route names, helpers
```

Controllers call use cases, and use cases depend on interfaces that InversifyJS binds to
infrastructure classes. The separation is not complete yet: some use cases still import Mongoose
sessions, the Redis client and the HTTP error classes directly.

### How money stays correct

- Every wallet, order and holding change runs in one MongoDB transaction, which is retried if
  another request changed the same wallet.
- An order, SIP installment or NAV allotment is re-read inside its transaction, so a job that
  runs twice takes effect once.
- Rupee amounts are rounded to the paisa. Prices, NAVs and average prices keep their decimals, and
  fund units keep four.
- A limit buy reserves its money up front, and cancelling returns it. A sell checks the holding when
  it is filled.
- Weekend and holiday fund investments wait for the next published NAV.
- Top-ups are credited from the signed Stripe webhook, not from the browser.

## Running locally

You need Node.js 20 or newer, MongoDB running as a replica set (transactions need one), and Redis 5
or newer.

```bash
git clone https://github.com/Abisinan01/Three-M.git
cd Three-M/server
npm install --legacy-peer-deps
cp .env.example .env
npm run dev
```

```bash
cd Three-M/client
npm install
cp .env.example .env
npm run dev
```

Fill in both `.env` files first. The server refuses to start if a required variable is missing, and
names it.

## Tests

Run these from `server`:

| Command | Covers |
| --- | --- |
| `npm test` | Unit tests for use cases, entities and money rules |
| `npm run test:integration` | Trading, funds, SIPs and expenses against a real MongoDB |
| `npm run test:types` | Type check including the tests |
| `npm run lint` | Biome |

The integration tests start their own temporary MongoDB and never read your `.env`. `mongod` must be
on your `PATH`, or set `MONGOD_BIN` to its location.

## Deployment

Pull requests to `master` run lint, tests and both builds in GitHub Actions. A push to `master` then
deploys the API to EC2, where Docker Compose runs it with Redis behind nginx, and checks `/health`.
Vercel hosts the client.

nginx sits in front of the API, so set `TRUST_PROXY_HOPS=1` there. Without it, rate limits see every
visitor as the same address.

## Author

Abisinan, [github.com/Abisinan01](https://github.com/Abisinan01)

Licensed under ISC.

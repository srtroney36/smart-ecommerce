# Smart Ecommerce

One system for a direct-to-consumer shop in Bangladesh: the website, orders and delivery, stock and costing,
accounting, and a unified inbox where an AI sales agent answers customers on Messenger, Instagram, WhatsApp and the
website chat, and takes their orders.

It is its own backend (no Medusa). It brings together the best of two earlier systems: the store and its operations
from **Buno Home Decor**, and the inbox, AI agent and order processing from **Open Commerce**. Overlaps between them
were merged rather than carried over. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains what went where and why.

| Part | Folder | Stack |
|---|---|---|
| API (and the admin, served from the same origin in production) | `apps/server` | Node 24, Fastify 5, Postgres, zod. TypeScript runs directly (no build step) |
| Admin panel | `apps/admin` | React 18, Vite, Tailwind, TanStack Query |
| Storefront | `apps/storefront` | Next.js 15 (App Router), React 19, Tailwind |

## What it does

- **Storefront**: a homepage built in the admin, categories, collections and brands, search, product pages with
  variants and reviews, cart, a one-page phone-first checkout with delivery charged by district, cash on delivery,
  SSLCommerz and bKash, order tracking, accounts (password, SMS code or Google), a blog and pages, the website chat,
  and pixels (Meta, GA4, GTM, TikTok).
- **Orders**: a processing queue (to confirm, in production, to pack, packed, in transit, coming back, to collect)
  that shows how long the oldest order in each stage has waited, with bulk actions, pick lists and packing slips. Quick orders by phone or chat,
  pre-orders and custom pieces with a production step, Steadfast / RedX / Pathao booking and automatic status sync,
  cash on delivery recorded on delivery, refused parcels coming back into stock, returns and exchanges,
  follow-up flags, a full timeline, and each order's real profit.
- **Unified inbox and AI agent**: every channel in one list. The AI answers in the shop's voice, using live products,
  stock and delivery charges; it shows product cards and quick replies, reads customers' photos, remembers each
  customer's stage and interest, collects order details and places the order. It works in modes: off, suggest
  (drafts for a person to send) or automatic, and separately for orders: off, suggest, act & tell, or automatic. Hard guards stop it quoting a price nobody computed,
  and hand money questions, complaints and returns to a person, pausing it for that chat. There is a "try it as a
  customer" simulator and usage reporting.
- **Stock and costing**: a movement ledger for every unit, reservations for open orders, FIFO cost layers from
  restocks (with freight), counts and write-offs, suppliers, and a health check that the shelf agrees with the books.
- **Accounting**: cash on hand, profit and loss, net worth, a cash book that never double-counts what orders
  already know, partners' capital, fixed assets, and marketing spend with cost per message.
- **Team**: roles with fine-grained permissions (refunds and deleting orders must be granted by name), and an audit log.

## Run it locally

Needs Node 24. Postgres is optional for a first look: without `DATABASE_URL` the server uses an embedded PGlite
database in `apps/server/data`.

```bash
npm run install:all

# API on :9000 (with a demo store)
cp apps/server/.env.example apps/server/.env      # fill in what you need; everything is optional locally
npm run seed
npm run dev:server

# Admin on :5173 (proxies the API). The first visit asks you to create the owner account.
npm run dev:admin

# Storefront on :8000
cp apps/storefront/.env.example apps/storefront/.env.local
npm run dev:storefront
```

For Postgres and MinIO locally: `docker compose up -d postgres minio`, then set `DATABASE_URL` (see `.env.example`).

## Tests

```bash
npm test                 # the server: state machine, FIFO, AI guards, and end-to-end flows on PGlite
npm run typecheck        # server, admin and storefront
```

The end-to-end tests cover checkout to delivery (stock, courier booking and sync, cash collected, profit), refused
parcels, cancellations with refunds, pre-orders, bulk actions, permissions, and the AI agent in each mode against
a faked Claude API (tool use, structured replies, prompt caching, order taking, the money guard, hand-offs), plus
Meta's webhook (signatures, retries, echoes, the 24-hour window).

## Deploy

`docker compose up -d --build` runs Postgres, MinIO, the API with the admin built in, and the storefront. Put a
reverse proxy with TLS in front: one domain for the API + admin (e.g. `admin.shop.com`), one for the storefront.

Then, from the admin:
1. **Settings → Store**: name, logo, colour, contact numbers. **Delivery charges**: your zones.
2. **Settings → Checkout & payments / Couriers / Notifications**: switch on what you configured on the server
   (secrets stay in `apps/server/.env`; each setting tells you if its keys are missing).
3. **AI agent**: start replies in *Suggest*, fill in the shop's voice, rules and policies, try it as a customer,
   then switch to *Automatic* when the drafts read right.
4. **AI agent → Channels**: connect Messenger, Instagram and WhatsApp (one Meta app; webhook `<api>/webhooks/meta`).

Migrations run when the server starts. The owner can also be created from the command line:
`npm run create-owner --prefix apps/server -- owner@shop.com "Name" 'password'`.

# Architecture

## Shape

```
 Storefront (Next.js)  ─┐                          ┌─ Meta webhook (Messenger, Instagram, WhatsApp)
 Website chat widget   ─┼──► API (Fastify) ◄───────┼─ Courier webhooks / status sync job
 Admin (React, served  ─┘      │   │               └─ Payment gateway callbacks (SSLCommerz, bKash)
   by the API)                 │   └──► AI provider (Claude by default; any OpenAI-compatible API)
                               ▼
                         Postgres (PGlite in tests)
```

`apps/server/src/modules/*` holds one folder per domain. Each mutation runs in one database transaction; events
(`order.placed`, `message.received`, ...) are published after the commit to an in-process bus, which drives
notifications, the AI agent and live updates to open admin tabs (Server-Sent Events).

| Module | Owns |
|---|---|
| `settings` | One settings store: every section is a zod schema with defaults. Secrets live only in the environment. |
| `catalog` | Products, variants, options, images, categories, collections, brands, and each product's notes for the AI. |
| `inventory` | The stock ledger (`stock_movements`), reservations, FIFO cost layers (`stock_batches`), costing, suppliers, health. |
| `customers` | One record per person, shared by orders and inbox conversations; customer sign-in. |
| `commerce` | Delivery zones, promotions, carts, checkout, tracking. |
| `orders` | The state machine (`state.ts`), every action (`service.ts`), the processing queue, economics. |
| `payments`, `couriers`, `notifications` | Gateways, Steadfast / RedX / Pathao, email / SMS / Telegram. |
| `content`, `media` | Homepage builder, blog, pages, reviews; uploads (disk or S3). |
| `accounting`, `insights` | Accounts and the cash book, courier payouts, payroll, supplier advances, partners, assets, marketing spend, opening balances; profit and sales reports. See *The books* below. |
| `inbox`, `ai` | Channels, the gateway, webhooks, the website chat; the agent, its tools, prompt, guards and modes. |

## Where things came from, and what was merged

### From Buno Home Decor (Medusa)

Kept, rebuilt on our own backend: the storefront and checkout, district delivery pricing, SSLCommerz and bKash
(with server-side validation of every payment), Steadfast / RedX / Pathao (same request shapes), email / SMS,
pixels, phone OTP and Google sign-in, the homepage builder, blog, reviews, brands, product card settings, RBAC with
high-risk actions, the order types (ready stock, pre-order, custom), order economics, FIFO costing and the cash book.

Redundancies removed:

| In Buno | Now |
|---|---|
| Four settings modules (`storeSettings` with 17 migrations, `trackingSettings`, `authSettings`, `courierConfig`) | One `settings` store with typed sections |
| Two costing systems (`variant_cost` in "basic" mode, FIFO batches in "advanced") with a destructive "roll" to switch | One: FIFO batches, with the variant's cost price as the fallback for units no batch covers. No modes, no reset |
| Medusa's inventory items / levels / locations, plus Buno's own `variant-stock` restock/adjust layer on top | Stock on the variant, kept equal to one movement ledger; reservations per order line |
| Medusa's order / fulfilment / payment status, plus `orderProcessing` stored stages kept "in sync" by subscribers | One order model: staff move `status`; payment, fulfilment and return status are derived from transactions, parcels and returns |
| `@medusajs/draft-order` plugin and the custom Quick Order page | One quick-order flow (`POST /admin/orders`); drafts are orders in `draft` status |
| `@agilo/medusa-analytics-plugin` and the custom Sales Insights | One report (`insights/report.ts`) built from each order's real profit |
| Ledger categories for courier fees, refunds and production cost (Medusa didn't know them) | Recorded on the order itself; the cash book only holds what orders can't see, so nothing is counted twice |
| Medusa's Admin + custom widgets and routes | One admin built around the shop's workflows |

### From Open Commerce

Kept: the unified inbox (channels with prefixed contact ids → a `channel` + `external_id` pair; capabilities per
channel; the 24-hour reply window; one outbound gateway; owner replies from Meta's inbox pausing the AI), the AI
modes for replies and orders, drafts for a person, hand-offs, burst coalescing and stale-turn aborts, the agent's
contract (stage, substage, interest, summary, order details, owner note), the guards (prices, money safety,
repetition), the processing queue with stage counts and "oldest waiting", order flags with follow-up days, bulk
actions with one result per order, and the order state machine's derived statuses.

Changed:

| In Open Commerce | Now |
|---|---|
| The Messenger AI ran in n8n workflows (prompt + Code nodes), the panel ran a copy for web/Instagram | One in-process agent for every channel (`ai/agent.ts`) |
| The model answered from a catalog pasted into the prompt | The model calls tools: product search, product details with live stock, delivery charge, an exact order total, order status |
| JSON parsed from free text | Structured output (a JSON schema) with strict tools |
| Gemini / Ollama only | Claude by default (prompt cached, refusal fallback), or any OpenAI-compatible API, with a fallback provider |
| Multi-tenant (row-level security, plans, billing) | One shop per deployment, as Buno was. The inbox and agent are per shop |
| Inbox customers separate from order customers (SQLite per business) | One `customers` table: a chat links to the customer as soon as a phone number is known |

## The books

Accounting is its own cash book. It reads orders and stock one way, read-only, and never writes to them.

- **Money is where it really is.** `accounts` (cash in hand, bank, bKash, ...). Every cash-book row (`ledger_entries`) moves one
  account. Balances are SUMs, never stored. Cash is **not** inferred from orders: it moves only when someone records money
  moving. A transfer between accounts is two rows and is neither income nor expense.
- **Couriers hold the COD until they pay out.** What a courier owes us = its opening balance + delivered parcels since the books
  started (COD collected − its fee; a returned parcel costs just its fee) − payouts + corrections. A payout lands in an account
  and carries the consignment list from the courier's statement; matching that list shows what it should have been and which
  delivered parcels are still waiting. "Match the app balance" writes any gap down as a visible correction (it reaches profit).
- **Profit has one definition** (`insights/report.ts`, used by Reports, the home dashboard and Accounting): revenue − cost of
  goods − courier charges − returns − stock written off (+ stock found), minus the cash book's expenses (marketing, packaging
  bought, salaries, rent, other, cash-count shortages), plus other income and courier corrections. Packaging counts once, as
  what was bought; the per-parcel packaging setting is only an estimate inside each order's own profit.
- **Net worth** = accounts + what couriers hold + stock at FIFO cost + advances held by suppliers + fixed assets owned. The
  Overview's **books check** compares how much net worth grew (beyond opening position and partner capital) with the profit
  report since the books started: a gap means money that moved but was not recorded.
- **Starting at any point.** Setup takes a start date, an opening balance per account and per courier; opening stock and
  "owned from the start" assets move no cash. Rough figures are fine; "Count your money" corrects an account and the
  difference is kept as a visible adjustment.
- **Paying for stock.** An advance or deposit to a supplier is an asset (`supplier_advance`), not an expense. A restock may use
  up to that supplier's advance balance (`stock_batches.advance_applied`); only the rest is paid from an account.
- **Payroll.** Employees have a monthly salary; paying writes a `salary` row tagged with the person and the month it is for, so
  "who is still owed" is a SUM.

## Rules the code keeps

- **Never store a second copy of the truth.** Payment, fulfilment and return status, stock on hand (vs the ledger),
  remaining batch quantities, partner balances: all derived, and checked where they are cached.
- **A status change performs the real action.** Shipping takes the stock out; delivering records the cash;
  receiving a returned parcel puts the stock back.
- **Money is stored as-is** (৳800 is `800`, never cents), `numeric(14,2)`.
- **The AI never sends a price nobody computed**, never claims a payment it can't see, and a person can always take
  over a chat.
- **Secrets only in the environment**; settings say whether each integration is configured.

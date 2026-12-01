// Default storefront pages across Information, Support, and Consumer Policy.
// Inserted only when missing (ON CONFLICT DO NOTHING), so edits made in Admin → Website → Pages are always preserved.
import type { Tx } from '../../db/pool.ts';
import { newId } from '../../lib/ids.ts';

export type FooterGroup = 'information' | 'support' | 'consumer_policy';

export type DefaultPage = {
  slug: string;
  title: string;
  footer_group: FooterGroup;
  position: number;
  seo_description: string;
  content: string;
};

export const DEFAULT_PAGES: DefaultPage[] = [
  // ---- INFORMATION ----------------------------------------------------------------------------------------
  {
    slug: 'about-us',
    title: 'About Us',
    footer_group: 'information',
    position: 10,
    seo_description: 'Learn about our story, craftsmanship, and commitment to quality home & lifestyle products.',
    content: `Welcome to our store — your go-to destination for thoughtfully crafted products at honest prices, delivered fast and safely across Bangladesh.

## Our Story

We started with a simple goal: make well-made, everyday pieces accessible without middlemen markups. Every item in our catalog is inspected before packing so what arrives at your door looks and feels just like what you saw online.

## Why Shop With Us

- **Quality Checked**: Every piece is checked by hand before dispatch.
- **Fast Nationwide Delivery**: Inside Dhaka in 1–2 business days, outside Dhaka in 2–4 business days.
- **Open & Check on Delivery**: With Cash on Delivery, you can inspect your parcel in front of the delivery person.
- **Real Human + Instant Support**: Reach us anytime via Website Chat, Messenger, Instagram, WhatsApp, or phone.`,
  },
  {
    slug: 'contact-us',
    title: 'Contact Us',
    footer_group: 'information',
    position: 20,
    seo_description: 'Get in touch with our customer care team by phone, live chat, WhatsApp, or email.',
    content: `Have a question about a product, custom request, or an existing order? Our team is happy to help every day from **10:00 AM to 10:00 PM**.

## Reach Us Directly

- **Live Chat**: Click the chat bubble at the bottom-right corner of our website for an instant response.
- **Phone / Hotline**: See the hotline number in our website header and footer.
- **Social Inbox**: Message us on Facebook Messenger, Instagram, or WhatsApp.

## Bulk & Corporate Orders

Looking for corporate gifts, event souvenirs, or wholesale quantities? Send us a message with the product names, quantities, and your target delivery date — our team will get back to you with a tailored quote within 24 hours.`,
  },
  {
    slug: 'company-information',
    title: 'Company Information',
    footer_group: 'information',
    position: 30,
    seo_description: 'Official business details, operating hours, fulfilment standards, and studio location.',
    content: `## Who We Are

We are a direct-to-consumer retail and design brand based in Bangladesh, operating our own fulfilment, quality control, and customer support from one unified workspace.

## Operations & Fulfilment

- **Operating Hours**: Saturday – Thursday, 10:00 AM – 8:00 PM (Online chat & order support available 7 days a week).
- **Currency**: All prices on this website are listed in **Bangladeshi Taka (BDT / ৳)** and include applicable taxes unless stated otherwise.
- **Courier Partners**: Steadfast, Pathao, RedX, and our dedicated local delivery team.`,
  },
  {
    slug: 'terms-and-conditions',
    title: 'Terms & Conditions',
    footer_group: 'information',
    position: 40,
    seo_description: 'Terms of use, pricing, order acceptance, and customer responsibilities when shopping with us.',
    content: `By browsing our website or placing an order, you agree to the terms below.

## 1. Product Descriptions & Colours

We photograph and describe every product as accurately as possible. Handcrafted items may have slight natural variations in grain, glaze, or weave, and screen settings may cause minor colour differences.

## 2. Pricing & Availability

- All prices are shown in **BDT (৳)**.
- Stock is reserved as soon as your order is placed. If an item becomes unavailable due to an unexpected stock discrepancy, we will inform you immediately to offer an alternative or a full refund.

## 3. Order Confirmation

Orders placed via Cash on Delivery may receive a quick phone call or message confirmation before dispatch. Repeated uncollected/refused parcels without a valid issue may restrict future Cash on Delivery eligibility.`,
  },
  {
    slug: 'privacy-policy',
    title: 'Privacy Policy',
    footer_group: 'information',
    position: 50,
    seo_description: 'How we collect, use, and protect your personal information when you shop or chat with us.',
    content: `Your privacy matters to us. We collect only the information needed to process your order and support you.

## What We Collect

- **Order & Delivery Details**: Your name, mobile number, delivery address, and optional email address.
- **Chat History**: Messages sent through our website chat, Messenger, Instagram, or WhatsApp so our team can assist you seamlessly.

## How We Use Your Information

- To confirm, pack, and deliver your parcels through our courier partners.
- To send order updates, tracking links, and support replies.
- **We never sell or rent your personal details** to third parties.

## Data Removal Requests

If you would like your account or saved addresses removed, contact our support team and we will process your request promptly.`,
  },
  {
    slug: 'careers',
    title: 'Careers',
    footer_group: 'information',
    position: 60,
    seo_description: 'Join our growing team across customer experience, fulfilment, creative content, and operations.',
    content: `We are always excited to meet thoughtful, energetic people who care about great products and warm customer service.

## Areas We Hire In

- **Customer Experience & Social Commerce**: Helping customers find the right piece over chat and phone.
- **Fulfilment & Quality Control**: Inspecting, carefully packing, and coordinating daily dispatches.
- **Photography, Video & Merchandising**: Showcasing new arrivals and telling product stories.
- **Craft & Production**: Working with partner artisans and workshops.

## How to Apply

Send your CV or portfolio along with a short note about what role interests you to our email address listed in the footer. Even when no specific opening is listed, we keep strong applications on file for upcoming roles.`,
  },

  // ---- SUPPORT --------------------------------------------------------------------------------------------
  {
    slug: 'support-center',
    title: 'Support Center',
    footer_group: 'support',
    position: 10,
    seo_description: 'Quick help for orders, delivery updates, returns, exchanges, and product questions.',
    content: `Need help with an order or have a question before buying? Start here for the fastest resolution.

## Quick Self-Service

- **Track a Parcel**: Visit [Order Tracking](/order-tracking) and enter your Order Number and Mobile Number.
- **Return or Exchange**: Read our [Happy Return](/pages/happy-return) and [Exchange](/pages/exchange) guidelines.
- **Delivery Charges & Timelines**: Check our [Shipping](/pages/shipping) page.

## Talk to a Person

1. **Website Live Chat**: Tap the chat icon at the bottom-right of any page.
2. **Phone Hotline**: Call us directly during support hours (10:00 AM – 10:00 PM).
3. **Damaged or Wrong Item?**: Send us your **Order #** and a clear photo within **3 days of delivery** — we prioritize resolution within 24 hours.`,
  },
  {
    slug: 'how-to-order',
    title: 'How to Order',
    footer_group: 'support',
    position: 20,
    seo_description: 'Step-by-step guide to ordering on our website, live chat, WhatsApp, or phone.',
    content: `Ordering takes less than a minute — no account registration required!

## Step-by-Step on the Website

1. **Choose Your Item**: Browse categories or search for a product. Select your preferred colour/size and quantity.
2. **Add to Cart or Buy Now**: Click **Buy Now** for instant one-page checkout, or **Add to Cart** to combine multiple items.
3. **Enter Delivery Details**: Type your name, 11-digit mobile number, full address, and select your **District** (the exact delivery charge updates automatically).
4. **Pick a Payment Method**: Choose **Cash on Delivery** or online payment (bKash / Card / Mobile Banking when enabled) and click **Place Order**.

## Order by Chat or Phone

Prefer messaging? Simply send the product name or screenshot on our **Website Chat**, **Messenger**, **Instagram**, or **WhatsApp**, along with your name, phone number, and address — we will place the order for you right away.`,
  },
  {
    slug: 'order-tracking',
    title: 'Order Tracking',
    footer_group: 'support',
    position: 30,
    seo_description: 'Track your order status and live courier parcel updates using your order number and phone number.',
    content: `Enter your **Order Number** (for example \`1001\`) and the **Mobile Number** used at checkout above to see real-time progress from confirmation to doorstep delivery.

### Understanding Order Stages

- **Order Placed**: We have received your order and reserved your items.
- **Confirmed**: Our team has verified your order and sent it to packing (or production for custom/pre-order items).
- **Handed to Courier**: Your parcel is on the way — click the courier tracking link to follow live hub updates.
- **Delivered**: Your parcel has been delivered.`,
  },
  {
    slug: 'payment',
    title: 'Payment',
    footer_group: 'support',
    position: 40,
    seo_description: 'Available payment methods including Cash on Delivery, bKash, Nagad, and cards.',
    content: `We offer safe, flexible ways to pay for your order across Bangladesh.

## 1. Cash on Delivery (COD)

- Available **nationwide** across all 64 districts.
- Pay in cash directly to the delivery person when your parcel arrives at your doorstep.

## 2. Mobile Banking & Cards (Online Payment)

- When online payment gateways (**bKash** / **SSLCommerz**) are active at checkout, you can pay securely using **bKash, Nagad, Rocket, Visa, Mastercard, or AMEX**.
- Online payments are verified automatically — our team will never ask for your OTP or PIN.

## 3. Custom & Pre-Order Items

For personalized or made-to-order pieces, our team may request a small advance confirmation via official payment channels before production begins.`,
  },
  {
    slug: 'shipping',
    title: 'Shipping',
    footer_group: 'support',
    position: 50,
    seo_description: 'Delivery timelines, district-wise shipping charges, and packaging care.',
    content: `Every parcel is packed with protective cushioning so fragile and handcrafted items travel safely.

## Delivery Timelines

- **Inside Dhaka**: **1–2 business days** after order confirmation.
- **Dhaka Sub-Urban (Savar, Gazipur, Keraniganj, Narayanganj)**: **2–3 business days**.
- **Outside Dhaka (All Districts)**: **2–4 business days**.

*(Made-to-order and pre-order items include an additional production window noted on the product page.)*

## Delivery Charges

Your exact delivery fee is calculated automatically on the product page and at checkout as soon as you choose your **District**. Promotions or orders above eligible thresholds may qualify for reduced or free shipping.`,
  },
  {
    slug: 'faq',
    title: 'FAQ',
    footer_group: 'support',
    position: 60,
    seo_description: 'Frequently asked questions about delivery, checking parcels, returns, and custom orders.',
    content: `## Can I check the product in front of the delivery person?

Yes! With Cash on Delivery, you are welcome to open and inspect your item in front of the courier rider. If anything arrived damaged or incorrect, let us know immediately while the rider is present.

## Do I need an account to order?

No — you can check out as a guest using just your name, phone number, and address. Creating an account is optional and lets you view past orders and save addresses.

## How do I use a promo or discount code?

On the **Checkout** page, enter your code in the **Promo code** box and click **Apply** before placing your order.

## What if an item I want is out of stock?

Message us on live chat or WhatsApp! Many of our items are restocked weekly or can be crafted on request.`,
  },

  // ---- CONSUMER POLICY ------------------------------------------------------------------------------------
  {
    slug: 'happy-return',
    title: 'Happy Return',
    footer_group: 'consumer_policy',
    position: 10,
    seo_description: 'Our hassle-free Happy Return promise for damaged, defective, or incorrect items.',
    content: `We want you to love what you bring home. Our **Happy Return** policy keeps returns simple, fair, and stress-free.

## Eligible Returns

You can return an item within **3 days (72 hours)** of delivery if:
- The item arrived **damaged or broken** in transit.
- You received the **wrong product, size, or colour**.
- There is a clear manufacturing defect.

## How It Works

1. **Check on Delivery**: Whenever possible, inspect your parcel in front of the delivery rider. If there is an issue, you may hand it straight back with **zero return charge**.
2. **After Delivery**: Send us your **Order #** and a clear photo/short video of the item and packaging within 72 hours via chat or phone.
3. **Fast Resolution**: Once approved, we arrange a free replacement or full refund — whichever you prefer.

*Items must be unused, unwashed, and in their original packaging with tags intact.*`,
  },
  {
    slug: 'refund-policy',
    title: 'Refund Policy',
    footer_group: 'consumer_policy',
    position: 20,
    seo_description: 'When refunds apply, how they are processed, and expected refund timelines.',
    content: `When an order is cancelled after advance payment or a return is approved under our Happy Return policy, we process refunds transparently and quickly.

## Refund Methods & Timelines

- **bKash / Nagad**: Refunded within **2–3 business days** after return approval or cancellation.
- **Card / Bank (SSLCommerz)**: Initiated within **2–3 business days**; your bank typically reflects the credit within **5–7 working days**.
- **Store Credit / Replacement**: Instant if you prefer putting the amount toward another product.

## Delivery Fee on Refunds

- If the return is due to a **damaged, defective, or wrong item** sent by us, **100% of your payment including delivery charges** is refunded.
- For change-of-mind returns (where eligible), original shipping charges are non-refundable.`,
  },
  {
    slug: 'exchange',
    title: 'Exchange',
    footer_group: 'consumer_policy',
    position: 30,
    seo_description: 'How to exchange a product for a different size, colour, or item.',
    content: `Ordered the wrong size or want to swap for another colour or design? We are happy to help with an exchange.

## Exchange Conditions

- Request the exchange within **3 days of receiving your parcel**.
- The product must be **unused, undamaged, and in its original packaging**.
- Custom-engraved or personalized made-to-order pieces cannot be exchanged unless defective.

## Exchange Process & Charges

1. Contact us on live chat, WhatsApp, or phone with your **Order #** and the item/variant you would like instead.
2. **Wrong/Damaged Item Sent by Us**: Exchange delivery is **100% free**.
3. **Size / Preference Swap**: Standard courier exchange delivery charge applies; any price difference between items is settled on delivery.`,
  },
  {
    slug: 'cancellation',
    title: 'Cancellation',
    footer_group: 'consumer_policy',
    position: 40,
    seo_description: 'How and when you can cancel an order before or after dispatch.',
    content: `Plans change — here is how order cancellations work at each stage.

## Before Dispatch

- You can cancel **any ready-stock order free of charge** before it is handed over to the courier.
- Simply message us on live chat or call our hotline with your **Order #** and mobile number.
- Any online payment made for the cancelled order is refunded in full.

## Custom & Made-to-Order Items

- Custom pieces can be cancelled within **12 hours** of placing the order, before production starts. Once crafting has begun with your custom specifications, cancellations may not be possible.

## After Dispatch

Once a parcel is already in transit with the courier, please wait for the rider's call or contact our support team so we can coordinate a smooth return.`,
  },
  {
    slug: 'pre-order',
    title: 'Pre-Order',
    footer_group: 'consumer_policy',
    position: 50,
    seo_description: 'How pre-orders and made-to-order handcrafted items are scheduled, produced, and delivered.',
    content: `Some of our signature pieces and upcoming collections are offered on **Pre-Order** or **Made-to-Order** basis so our workshop can craft them fresh for you.

## How Pre-Orders Work

1. **Estimated Lead Time**: Each pre-order or made-to-order product displays its estimated crafting window (typically **5–10 business days**).
2. **Confirmation**: After you place your order, our team confirms the expected dispatch date by phone or message.
3. **Combined Carts**: If your order includes both ready-stock and pre-order items, they ship together once the pre-order piece is ready — or ask us to split-ship the ready items first.
4. **Delays**: If an unexpected workshop delay occurs beyond the promised window, we will notify you proactively and offer the option to wait or cancel for a full refund.`,
  },
  {
    slug: 'extra-discount',
    title: 'Extra Discount',
    footer_group: 'consumer_policy',
    position: 60,
    seo_description: 'Seasonal offers, welcome promo codes, bundle deals, and loyalty savings.',
    content: `Love saving a little extra? Here are the ways to enjoy special discounts on our store.

## Welcome & Promo Codes

- Look out for active promo codes announced in the top banner of our website and on our social pages (for example, try **\`WELCOME10\`** on eligible orders!).
- Enter your code on the **Checkout** page and click **Apply** to see your instant savings before placing the order.

## Seasonal Campaigns & Bundles

- Follow our Facebook and Instagram pages for Eid, Pohela Boishakh, Winter Home, and Flash Deals.
- Promo codes apply to product subtotals and cannot typically be stacked with other coupon codes unless stated in the campaign terms.

## Bulk & Repeat Buyer Perks

Ordering **5 or more items** for gifting, home makeovers, or office decor? Chat with our team before ordering for a custom bundle discount!`,
  },
];

// Upgrade untouched one-sentence seed placeholders from earlier versions and insert any missing default pages.
export async function ensureDefaultPages(tx: Tx) {
  // Rename legacy short slugs if the new canonical slug isn't there yet.
  await tx.query(`UPDATE pages SET slug = 'terms-and-conditions', title = 'Terms & Conditions'
    WHERE slug = 'terms' AND NOT EXISTS (SELECT 1 FROM pages WHERE slug = 'terms-and-conditions')`);
  await tx.query(`UPDATE pages SET slug = 'privacy-policy', title = 'Privacy Policy'
    WHERE slug = 'privacy' AND NOT EXISTS (SELECT 1 FROM pages WHERE slug = 'privacy-policy')`);
  await tx.query(`UPDATE pages SET slug = 'happy-return', title = 'Happy Return'
    WHERE slug = 'returns' AND NOT EXISTS (SELECT 1 FROM pages WHERE slug = 'happy-return')`);

  for (const p of DEFAULT_PAGES) {
    await tx.query(
      `INSERT INTO pages (id, slug, title, content, is_published, show_in_footer, footer_group, position, seo_description)
       VALUES ($1, $2, $3, $4, true, true, $5, $6, $7)
       ON CONFLICT (slug) DO NOTHING`,
      [newId('page'), p.slug, p.title, p.content, p.footer_group, p.position, p.seo_description],
    );
  }

  // Upgrade the 5 one-liner demo placeholders if they still contain the exact untouched stub text, and align footer_group.
  const legacyStubs: Record<string, string> = {
    'about-us': 'We are a small studio making home decor by hand.',
    'shipping': 'Inside Dhaka 1-2 days, outside Dhaka 2-4 days. Cash on delivery everywhere.',
    'happy-return': 'Received something damaged or wrong? Message us within 3 days with a photo and we will sort it out.',
    'privacy-policy': 'We use your details only to deliver your order.',
    'terms-and-conditions': 'Prices are in BDT and include VAT.',
  };
  for (const p of DEFAULT_PAGES) {
    const stub = legacyStubs[p.slug];
    if (stub) {
      await tx.query(
        `UPDATE pages SET content = $2, footer_group = $3, position = $4, seo_description = COALESCE(seo_description, $5)
         WHERE slug = $1 AND content = $6`,
        [p.slug, p.content, p.footer_group, p.position, p.seo_description, stub],
      );
    }
  }
}

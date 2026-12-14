import "dotenv/config";
import { getStripe } from "../lib/stripe";

const stripe = getStripe();

async function main() {
  const productName = "Payment Lifecycle Lab — Pro";
  const listed = await stripe.products.list({ active: true, limit: 100 });
  let product = listed.data.find((item) => item.name === productName);

  if (!product) {
    product = await stripe.products.create({
      name: productName,
      description: "Demo one-time purchase for the SaaS Payment Lifecycle Lab.",
      metadata: { project: "saas-payment-lifecycle-lab", tier: "pro" },
    });
    console.log("Created product:", product.id);
  }

  const existing = await stripe.prices.list({ product: product.id, active: true, limit: 100 });
  let price = existing.data.find((item) => item.lookup_key === "payment_lab_pro_once");

  if (!price) {
    price = await stripe.prices.create({
      product: product.id,
      unit_amount: 1900,
      currency: "usd",
      lookup_key: "payment_lab_pro_once",
      nickname: "Pro — one time",
    });
    console.log("Created price:", price.id);
  }

  console.log(`Add this to .env: STRIPE_PRICE_ID=${price.id}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

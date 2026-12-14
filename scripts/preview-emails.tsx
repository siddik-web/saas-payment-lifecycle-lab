import { mkdir, writeFile } from "node:fs/promises";
import {
  abandonedCheckoutEmailHtml,
  adminPurchaseEmailHtml,
  purchaseEmailHtml,
  refundEmailHtml,
} from "../src/lib/email";

const output = "email-previews";
await mkdir(output, { recursive: true });
const previews: Record<string, string> = {
  "purchase-confirmation.html": purchaseEmailHtml("customer@example.com", 4900, "usd"),
  "admin-purchase.html": adminPurchaseEmailHtml("customer@example.com", 4900, "usd", "cs_test_preview"),
  "refund.html": refundEmailHtml(4900, "usd", true),
  "abandoned-checkout.html": abandonedCheckoutEmailHtml("https://example.com/checkout/recovery-preview"),
};

for (const [filename, html] of Object.entries(previews)) {
  await writeFile(output + "/" + filename, html, "utf8");
  console.info("Generated " + output + "/" + filename);
}

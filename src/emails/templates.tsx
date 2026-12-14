import {
  Body, Button, Container, Head, Heading, Hr, Html, Preview, Section, Text,
} from "@react-email/components";
import React from "react";

const baseStyle = { backgroundColor: "#f4f6f8", fontFamily: "Arial, sans-serif", margin: "0", padding: "32px 12px" };
const cardStyle = { backgroundColor: "#ffffff", border: "1px solid #e5e7eb", borderRadius: "12px", margin: "0 auto", maxWidth: "560px", padding: "32px" };
const muted = { color: "#64748b", fontSize: "14px", lineHeight: "22px" };
const buttonStyle = { backgroundColor: "#172033", borderRadius: "6px", color: "#ffffff", display: "inline-block", fontSize: "14px", padding: "12px 18px", textDecoration: "none" };

function Layout({ preview, children }: { preview: string; children: React.ReactNode }) {
  return <Html><Head /><Preview>{preview}</Preview><Body style={baseStyle}>
    <Container style={cardStyle}>
      {children}
      <Hr style={{ borderColor: "#e5e7eb", margin: "28px 0 16px" }} />
      <Text style={muted}>Payment Lifecycle Lab · Automated message, please do not reply.</Text>
    </Container>
  </Body></Html>;
}

function money(amount: number, currency: string) {
  return new Intl.NumberFormat("en", { style: "currency", currency: currency.toUpperCase() }).format(amount / 100);
}

export function PurchaseConfirmationEmail({ email, amount, currency }: { email: string; amount: number; currency: string }) {
  return <Layout preview="Your payment is confirmed">
    <Heading as="h1">Payment confirmed</Heading>
    <Text>Thanks for your purchase, {email}.</Text>
    <Section style={{ backgroundColor: "#f8fafc", borderRadius: "8px", padding: "16px" }}>
      <Text style={{ margin: "0", color: "#64748b", fontSize: "13px" }}>Amount paid</Text>
      <Heading as="h2" style={{ margin: "8px 0 0" }}>{money(amount, currency)}</Heading>
    </Section>
    <Text>Your demo Pro access is now active.</Text>
  </Layout>;
}

export function AdminPurchaseEmail({ email, amount, currency, sessionId }: { email: string; amount: number; currency: string; sessionId: string }) {
  return <Layout preview="A new purchase was completed">
    <Heading as="h1">New purchase</Heading>
    <Text>A customer completed a payment.</Text>
    <Text><strong>Customer:</strong> {email}</Text>
    <Text><strong>Amount:</strong> {money(amount, currency)}</Text>
    <Text><strong>Checkout session:</strong> {sessionId}</Text>
  </Layout>;
}

export function RefundEmail({ amountRefunded, currency, fullRefund }: { amountRefunded: number; currency: string; fullRefund: boolean }) {
  return <Layout preview="Your refund has been updated">
    <Heading as="h1">{fullRefund ? "Your payment was refunded" : "Your refund was updated"}</Heading>
    <Text>We have processed a {fullRefund ? "full" : "partial"} refund of <strong>{money(amountRefunded, currency)}</strong>.</Text>
    <Text>{fullRefund ? "Your demo Pro access has been revoked." : "Your demo Pro access remains active."}</Text>
  </Layout>;
}

export function AbandonedCheckoutEmail({ checkoutUrl }: { checkoutUrl: string }) {
  return <Layout preview="Continue where you left off">
    <Heading as="h1">Still thinking it over?</Heading>
    <Text>Your checkout was not completed. You can return to the secure checkout page whenever you are ready.</Text>
    <Section style={{ margin: "24px 0" }}><Button href={checkoutUrl} style={buttonStyle}>Return to checkout</Button></Section>
    <Text style={muted}>This reminder should only be sent when the customer has explicitly opted in.</Text>
  </Layout>;
}

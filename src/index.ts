import { createApp } from "./app";
import { voucherClient } from "./tmn";

const API_KEY = (process.env.API_KEY ?? "").trim();
if (API_KEY.length < 16) {
    console.error("Refusing to start: set API_KEY (at least 16 chars). It must match VOUCHER_API_KEY in Street Town.");
    process.exit(1);
}

const app = createApp({
    apiKey: API_KEY,
    redeem: (phone, url) => voucherClient.redeemVoucher(phone, url) as any,
});

if (!process.env.VERCEL) {
    app.listen({
        hostname: "0.0.0.0",
        port: Number(process.env.PORT ?? 3000),
    });
    console.log(`Running on http://localhost:${app.server?.port}`);
}

export default app;

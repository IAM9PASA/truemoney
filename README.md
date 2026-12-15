# TrueMoney Voucher API

HTTP API for redeeming TrueMoney Wallet gift vouchers (อั่งเปา) into a phone number.

Built with [Elysia](https://elysiajs.com) and [Bun](https://bun.sh). Voucher redemption uses [`@prakrit_m/tmn-voucher`](https://www.npmjs.com/package/@prakrit_m/tmn-voucher).

This project is **not** affiliated with TrueMoney.

Street Town (Roblox) calls this from `st_truemoney.luau`.

## Requirements

- [Bun](https://bun.sh) 1.x

## Setup

```bash
bun install
```

## Run

Development (watches `src/index.ts`):

```bash
bun run dev
```

Production:

```bash
bun run build
bun run start
```

The server listens on [http://localhost:3000](http://localhost:3000).

## Docker

Requires Docker Compose.

```bash
docker compose up --build
```

The API is then at [http://localhost:3000](http://localhost:3000).


TrueMoney sits behind Cloudflare. This API talks to `gift.truemoney.com` with a Firefox TLS fingerprint (`impit`). After `src/` or dependency changes:

```bash
docker compose up --build -d
```

`bun install` must run **inside** the Linux image so `impit` gets the Linux native binary.

## Auth and config

| Env | Meaning |
| --- | --- |
| `API_KEY` | **Required**, at least 16 chars. Callers send it as `x-api-key` (or `Authorization: Bearer`). The service refuses to start without it. |
| `PORT` | Listen port (default 3000) |

Server-to-server only: there is no CORS. Do not expose the port to the internet; put it on a private Docker network with the caller (compose binds to 127.0.0.1 by default, set `BIND` to change).

## Endpoints

### `GET /` and `GET /health`

Health checks, no auth. `/` returns `voucher api working`, `/health` returns `{"status":"ok"}` (HTTP 200). Neither calls TrueMoney.

### `POST /redeem`

Redeems a voucher into the given TrueMoney Wallet phone number.

**Request** (header `x-api-key: <API_KEY>`)

```json
{
  "phone_number": "0812345678",
  "voucher_url": "https://gift.truemoney.com/campaign/?v=YOUR_VOUCHER_CODE"
}
```

`phone_number` must be 10 digits starting with `0`. `voucher_url` must be a `https://gift.truemoney.com/campaign/?v=CODE` link or a bare code (10-64 letters/digits).

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `phone_number` | string | yes | 10-digit Thai mobile number starting with `0` |
| `voucher_url` | string | yes | Full gift link or voucher code |

**Response** (always JSON; `outcome` is the field to branch on)

```json
{ "success": true, "outcome": "success", "code": "SUCCESS", "message": "รับเงินสำเร็จ", "data": { "name": "John Doe", "amount": "50.00" } }
```

```json
{ "success": false, "outcome": "rejected", "code": "VOUCHER_EXPIRED", "message": "ซองหมดอายุ" }
```

| `outcome` | Meaning | What the caller should do |
| --- | --- | --- |
| `success` | Money reached the wallet | Credit the buyer with `data.amount` |
| `rejected` | TrueMoney refused, nothing moved | Show `message`, let the buyer retry |
| `unknown` | Timeout, network, Cloudflare block, odd reply. The voucher **may** have been redeemed | Do not fail the order: hold it for a human and check the wallet |

HTTP status: `401` bad key, `400` bad input, otherwise `200`. Voucher codes and phone numbers are redacted from logs, and raw error text is never returned.

Only answers about the voucher itself are `rejected` (not found, expired, used, own voucher, condition not met). Maintenance, destination-wallet problems, `TARGET_USER_REDEEMED` (our wallet already got money from it), a bad API key and every timeout/network/odd reply are `unknown`, so the caller holds the order instead of burning the buyer's voucher.

A second request for a voucher that is still being redeemed gets `unknown` / `DUPLICATE_IN_FLIGHT` (it must never be credited). Successes are never cached or replayed. One redeem is capped at 30 s, keep your caller's timeout above that.

The Roblox script reaches this service over the public internet only if you publish the port yourself: the API key would then travel in clear text over HTTP, so put TLS in front or keep the caller on the same private network.

Common failure messages:

| Message | Meaning |
| --- | --- |
| กรุณาระบุเบอร์โทรศัพท์และลิงก์คูปอง | Missing `phone_number` or `voucher_url` |
| ไม่พบซอง | Voucher not found (`VOUCHER_NOT_FOUND`) |
| ซองหมดอายุ | Voucher expired |
| ซองถูกใช้ไปแล้ว | Voucher already redeemed |
| ไม่สามารถใช้ซองตัวเองได้ | Cannot redeem your own voucher |
| ไม่ตรงเงื่อนไข | Voucher conditions were not met |
| ไม่พบบัญชีผู้รับ | Destination wallet was not found |
| บัญชีนี้เคยรับซองนี้แล้ว | This number already redeemed the voucher |
| ระบบซองกำลังปิดปรับปรุง | TrueMoney voucher service is in maintenance |
| บัญชีผู้รับไม่พร้อมใช้งาน | Destination wallet is inactive |
| ข้อมูลไม่ถูกต้อง | Invalid input |
| การเชื่อมต่อหมดเวลา | TrueMoney timed out |
| เชื่อมต่อเซิร์ฟเวอร์ไม่สำเร็จ | Network error calling TrueMoney |

## Street Town (Roblox)

Copy `luau/st_truemoney.luau` to `ServerScriptService/server_services/`. Gacha shop `"topup"` calls this module.

| Config | Meaning |
| --- | --- |
| `API_URL` | Full redeem URL (`http://host:3000/redeem`) |
| `main.phone_number` | Destination TrueMoney wallet (not the player phone) |

- Success `data.amount` → `points_service.AddPoints`
- Fail `message` is shown to the player as-is

Keep the Luau copy in sync with the playground file.

## CORS

None. This is a server-to-server API.

## Project layout

```
src/index.ts           entry point (needs API_KEY)
src/app.ts             routes, auth, validation, dedupe cache
src/outcome.ts         SDK result -> success/rejected/unknown, log redaction
src/tmn.ts             TrueMoney client (Firefox TLS fingerprint)
tests/                 bun test
luau/st_truemoney.luau Street Town backup client (keep in sync with playground)
Dockerfile             Production image
docker-compose.yml     One-command local/container run
```

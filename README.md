# SlipTracker Cloud Backend (Cloudflare Workers + D1)

Backend สำหรับรองรับทั้ง **Web PWA**, **Android App**, และ **Telegram Bot** พร้อมระบบ **Multi-User (Workspace)** และกันสลิปซ้ำระดับฐานข้อมูล

## ขั้นตอนติดตั้งและ Deploy (ครั้งเดียว)

1. เข้าโฟลเดอร์ `backend/` แล้วล็อกอิน Cloudflare:
   ```bash
   npm install
   npx wrangler login
   ```
2. สร้างฐานข้อมูล **D1**:
   ```bash
   npx wrangler d1 create sliptracker-db
   ```
   นำ `database_id` ที่ได้ไปใส่ใน `wrangler.toml`
3. สร้างตารางในฐานข้อมูล:
   ```bash
   npx wrangler d1 execute sliptracker-db --remote --file=./schema.sql
   ```
4. ตั้งค่า Secrets (คีย์ลับจะไม่ถูกเก็บในโค้ด):
   ```bash
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put DASHBOARD_KEY
   npx wrangler secret put TELEGRAM_TOKEN
   ```
   *(ถ้าต้องการล็อกสิทธิ์ Telegram ใส่ `ALLOWED_TELEGRAM_USERS` เช่น `{"7077675206":"ปาล์ม"}` ด้วย)*
5. Deploy ขึ้น Cloud:
   ```bash
   npx wrangler deploy
   ```
6. นำ URL ที่ได้ (เช่น `https://sliptracker-api.<subdomain>.workers.dev`) ไปใส่ในหน้าตั้งค่าของ **แอป Android** และ **เว็บ PWA** ได้ทันที!
   และถ้าจะย้าย Telegram Webhook มาใช้ Worker ตัวนี้ด้วย ให้ชี้ Webhook ไปที่ `<WORKER_URL>/telegram`

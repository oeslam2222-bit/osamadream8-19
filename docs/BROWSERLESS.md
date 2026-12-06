# Browserless — متصفح مُدار لسكربتات Playwright

السكربت `scripts/browserless-smoke.ts` هو نقطة البداية لأي شغل أتمتة متصفح في
المشروع: يفتح صفحة عامة على متصفح Browserless المُدار (Chromium بعيد عبر CDP)
ويطبع عنوان الصفحة ويحفظ صورة. أي سكربت Playwright تاني في المشروع يبدأ بنفس
طريقة الاتصال بدل تشغيل متصفح محلي.

## 1. التوكن

1. سجّل/ادخل على https://browserless.io/account/
2. من الكارت `API Key` اضغط reveal ثم copy.
3. حطّه في `.env.local` (ملف متجاهَل في Git — لا تحطه في `.env.example` ولا في الكود):

```
BROWSERLESS_TOKEN="..."
```

المتغير **بدون** بادئة `VITE_` عشان أي حاجة بـ`VITE_` بتتحقن في JavaScript
اللي بيوصلك للعميل. التوكن سري ويُقرأ من السيرفر/السكربت فقط.

الريجن الافتراضي US West (`wss://production-sfo.browserless.io`). غيّره من
`BROWSERLESS_ENDPOINT` لو الهدف في أوروبا (`wss://production-ams.browserless.io`)
أو لو حسابك مداه endpoint مختلف.

## 2. التشغيل

```bash
npx tsx scripts/browserless-smoke.ts
# أو
npm run browserless:smoke

# صفحة تانية ومخرَج مختلف
npx tsx scripts/browserless-smoke.ts --url https://example.org --out artifacts/example.png
```

المخرَج المتوقع:

```
Connecting to wss://production-sfo.browserless.io …
Connected to Browserless (Chromium 1xx.x.x.x).
HTTP 200 — https://example.com
Title: Example Domain
Screenshot saved: artifacts/browserless-smoke.png (12345 bytes)
```

## 3. توصيل سكربت موجود

`playwright-core` هو العميل (مش محتاج تنزيل متصفح محلي). استبدل أي
`chromium.launch()` بـ:

```ts
import { chromium } from 'playwright-core';

const endpoint = new URL(process.env.BROWSERLESS_ENDPOINT || 'wss://production-sfo.browserless.io');
endpoint.searchParams.set('token', process.env.BROWSERLESS_TOKEN!);

const browser = await chromium.connectOverCDP(endpoint.toString());
// مهم: استخدم الـ context الافتراضي — newContext() مش بيورّث إعدادات السيرفر
const page = await (browser.contexts()[0] ?? browser).newPage();
```

باقي الكود (goto / click / screenshot) يفضل زي ما هو.

## ملاحظات

- التوكن لازم يفضل في البيئة، وممنوع طباعته في اللوج — السكربت بيطبع الهوست بس.
- `artifacts/` مخرَج تشغيل (صور/PDF)؛ امسحه أو تجاهله في Git زي أي build output.
- حدود الخطة (عدد الجلسات في الشهر) بتظهر كخطأ 429/401 عند الاتصال — راجع لوحة
  Browserless.

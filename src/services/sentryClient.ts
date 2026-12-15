/**
 * واجهة تحميل Sentry عند الطلب — ملف منفصل عشان الـchunk بتاعه ياخد اسم واضح
 * (sentryClient-*.js) ونقدر نستثنيه من تحميل الـPWA المسبق.
 */
export { init, captureException } from '@sentry/react';

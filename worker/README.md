# Firebase Storage setup

The Worker proxies uploads and downloads so room passwords remain the only way to access room files. Files are stored under a room-specific object path; Firebase download URLs are never exposed to the browser.

1. Enable Cloud Storage for the Firebase project and confirm its bucket matches `FIREBASE_BUCKET` in `index.js`.
2. Create a Google service account with the **Storage Object Admin** role scoped to that bucket, then create a JSON key.
3. In the existing Cloudflare Worker, add the complete service-account JSON as the secret `FIREBASE_SERVICE_ACCOUNT_JSON`. Never commit the key or put it in frontend configuration.
4. Deploy `index.js` to the existing Worker, preserving its D1 binding and `ADMIN_KEY`.
5. Check `/api/health`; it should return `features.storageConfigured: true`.

The Worker accepts files up to 25 MB. Keep the bucket private; the Worker checks the room session and room-specific object key on every download.

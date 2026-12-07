# Worker setup

## Individual member accounts

The Worker now requires both the room password and a personal account password. Passwords are hashed with PBKDF2-SHA-256 (100,000 iterations, the Cloudflare Web Crypto runtime limit) and are never returned by the API. Account names are room-scoped; each message is attributed to the authenticated account, not the name sent by the browser.

Before deploying the updated Worker:

1. Apply `migrations/0001-individual-members.sql` and then `migrations/0002-message-pins.sql` to the existing `private-chat-db` D1 database once each (Cloudflare Dashboard → D1 → `private-chat-db` → Console, or `npx wrangler d1 execute private-chat-db --remote --file=worker/migrations/0002-message-pins.sql` after the first migration). These additive migrations preserve chat data.
2. Deploy `index.js` to the existing Worker, preserving its D1 binding, `ADMIN_KEY`, and `FIREBASE_SERVICE_ACCOUNT_JSON`.
3. Publish the matching Pages frontend immediately after the Worker. Until Pages is updated, the old frontend cannot provide the required personal password and sign-ins will fail closed.
4. Open Faraops and choose **Add an account**. Use the existing Worker `ADMIN_KEY` to create an account for each participant, such as **Agent Black Cat** and **Agent Eagle**. Enter and confirm the current room password; account provisioning rehashes it at the supported iteration count without changing the password itself. Use unique personal passwords of at least 12 characters; don't put them in source control or share them in chat.
5. Sign in with the room password, account name, and personal password.

When an account is created, existing messages from its matching legacy sender name are assigned to it so the owner can edit or delete them. The other participant can't edit or delete those messages.

Members can pin and unpin messages for everyone in the room. Pinned state syncs with message polling and respects each member's history cutoff.

**Clear history for me** sets a cutoff for only the signed-in account. Messages remain stored, and other accounts can still see their history. The cutoff applies to that account across devices.

## Firebase Storage

The Worker proxies uploads and downloads so room passwords remain required to access room files. Files are stored under a room-specific object path; Firebase download URLs are never exposed to the browser.

1. Enable Cloud Storage for the Firebase project and confirm its bucket matches `FIREBASE_BUCKET` in `index.js`.
2. Create a Google service account with the **Storage Object Admin** role scoped to that bucket, then create a JSON key.
3. In the existing Cloudflare Worker, add the complete service-account JSON as the secret `FIREBASE_SERVICE_ACCOUNT_JSON`. Never commit the key or put it in frontend configuration.
4. The Worker accepts files up to 25 MB. Keep the bucket private; the Worker checks the room session and room-specific object key on every download. Deleting a message also removes its Firebase object.

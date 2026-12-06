# Cloudflare Pages deployment

## Website password

The Pages Function in `functions/_middleware.js` protects every website path with a signed cookie that lasts for the browser session. The signature expires after seven days. The website passphrase is not stored in the repository. The chat API remains on its separate Worker and requires both the room password and a personal account password.

Before deploying the password gate, add these as **production secrets** in the Cloudflare Pages project settings:

- `SITE_PASSWORD`: the website password chosen by the owner.
- `SITE_SESSION_SECRET`: a separate, randomly generated secret with at least 32 random bytes.

Do not put either value in source code or commit them. To generate a suitable session secret locally with PowerShell:

```powershell
& "C:\Program Files\Git\usr\bin\openssl.exe" rand -hex 32
```

Deploy the Pages project after both secrets are saved. Unauthenticated visitors will see the password form. A successful sign-in grants access until the browser session ends; the cookie is `Secure`, `HttpOnly`, and `SameSite=Strict`.

The function fails closed if either secret is missing, so configure both secrets before deploying it.

## Firebase file storage

See [worker/README.md](./worker/README.md) for Firebase Storage setup and the Cloudflare Worker secret.

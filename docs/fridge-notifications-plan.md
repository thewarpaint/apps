# Fridge: daily "going bad soon" notification

**Status:** Planned, not started. This document records the options explored and gives an implementation plan for each, so the work can be picked up later.

**Goal:** once a day, at a time the user chooses, the Fridge app sends a notification that summarises the items expiring in the next few days. It works on Android and desktop Chrome, and on iPhone when Fridge is installed to the home screen.

> **Unverified figures.** Pricing and free-tier numbers below are from memory. This environment couldn't reach firebase.google.com or developers.cloudflare.com. Check the linked pricing pages before deciding.

## Contents
1. [Background and constraints](#1-background-and-constraints)
2. [Why a server is required](#2-why-a-server-is-required)
3. [Shared design (all server options)](#3-shared-design-all-server-options)
4. [Option A: Firebase](#4-option-a-firebase)
5. [Option B: Cloudflare (recommended)](#5-option-b-cloudflare-recommended)
6. [Option C: no server, Chrome only (not recommended)](#6-option-c-no-server-chrome-only-not-recommended)
7. [Comparison](#7-comparison)
8. [Security and privacy](#8-security-and-privacy)
9. [Testing plan](#9-testing-plan)
10. [Open decisions](#10-open-decisions)

---

## 1. Background and constraints

**Today's app**
- `fridge/index.html` stores items in `localStorage['fridge.items.v1']` as `[{id, name, photo, exp, added}]`.
  - `exp` is a local date `YYYY-MM-DD`, or `null` for "no expiry".
  - `photo` is a JPEG data URL or `null`.
- There's no server, no account and no network use beyond loading the page.

**Repo conventions this touches** (see `AGENTS.md`)
- Self-contained `index.html` files with no build step and no dependencies. Third-party code is vendored into `vendor/` with its license.
- **No cross-origin requests.** Option A needs an explicit exception. Option B avoids one if the site is hosted on Cloudflare.
- One service worker, `sw.js`, with scope at the site root and shared by every app. Each app has its own manifest, so each installs separately.
- Bump `CACHE_NAME` (`apps-v<PR number>`) in every PR that changes a precached file.
- Merge only when asked.

**Platform facts that shape the design**
- **iOS/iPadOS web push** only works for web apps added to the home screen, on iOS 16.4 or later.
  - Permission must be requested from a user gesture, such as a tap, inside the installed app.
  - Each home-screen app has its own storage and its own push subscription, so the feature is enabled in the installed Fridge app, not in Safari.
- **Old installed copies still work.** A home-screen app installed from the old `fridge-tracker/` URL redirects to `fridge/` and keeps its storage. Push subscriptions belong to the service worker registration, which is site-wide, so they work from either install.
- **Push subscriptions require `userVisibleOnly: true`.** Every push must show a notification, so the server must never send an empty or silent push. If there's nothing to report, it sends nothing.

## 2. Why a server is required

A web page can't wake itself up at a fixed time:

| Mechanism | Problem |
|---|---|
| `setTimeout` or timers in the page | Only run while the page is open. |
| Notification Triggers (scheduled local notifications) | Never shipped. |
| Periodic Background Sync | Chromium only, installed PWA only, and the browser picks the timing (engagement-based, often less than daily). Not available on iOS. |
| **Web Push from a server** | **Works everywhere that matters, including iOS 16.4 or later from the home screen.** |

So any reliable solution needs three things:
1. somewhere to keep each user's settings, push subscription and the item names and dates,
2. a scheduled job,
3. a way to send a push.

Options A and B are two ways to provide those.

---

## 3. Shared design (all server options)

### 3.1 User-facing behaviour
- A new **"Daily summary"** section in Fridge, as a collapsible card or a settings sheet:
  - an on/off switch,
  - a time picker (default 08:00),
  - a horizon: "items expiring within N days" (default 3),
  - "include items that already went bad" (default on).
- Turning it on (from a tap):
  1. asks for notification permission,
  2. subscribes to push,
  3. registers with the server,
  4. uploads the current items.
  On iOS outside the home-screen app, show a hint: "Add Fridge to your Home Screen to get notifications".
- Turning it off unsubscribes, and deletes the server-side data (`DELETE /api/me`, or the Firestore document).
- **The notification:**
  - Title: "Fridge"
  - Body: for example "Use soon: milk (tomorrow), yogurt (in 2 days). Gone bad: spinach."
  - Icon: `fridge/icons/icon-192.png`
  - Tapping it opens or focuses `fridge/`.
- **No notification on days with nothing to report.**

### 3.2 Data that leaves the device
Minimal by design:
- **Items:** `[{id, name, exp}]`, only items with an expiry date. Photos never leave the device.
- **Settings:**
  - `tz`: IANA timezone from `Intl.DateTimeFormat().resolvedOptions().timeZone`,
  - `hour`: 0–23, plus optional `minute` (rounded to the scheduler's granularity),
  - `days`: the horizon,
  - `includeExpired`.
- **The push subscription:** endpoint and keys for Option B, or an FCM token for Option A.
- `localStorage` stays the source of truth. The server copy is a mirror, rewritten whole on every change (add, edit, delete, undo). It's small: a few KB at most.

### 3.3 Sync rules
- Write the full item list on every change, debounced by about 1s, so the server copy always matches what the user sees.
- On page load with notifications enabled, re-upload once. This covers changes made offline and changes made by older app versions.
- **If an upload fails** (offline, server error), mark the list dirty in `localStorage` and retry on the next change, on load, or on the `online` event.
- **Timezone or settings changes** re-register.
- **Recovery:** if the registration was lost (cleared data on the server, or a 401/404 response), re-register automatically while permission is still granted.

### 3.4 Scheduling and time zones
- Run the job **every hour** (or every 15 minutes for minute precision). For each user:
  1. Compute the local time in `tz` with `Intl.DateTimeFormat`, which handles daylight saving.
  2. If the local hour equals `hour` and `last_sent_date` is not today (local date), build the digest, send it, and set `last_sent_date`.
- `last_sent_date` makes reruns and retries idempotent, so nobody gets two summaries a day.
- **Digest logic** (a pure function, unit-tested): for each item with `exp`, compute `d = days(exp - localToday)`.
  - `d < 0` → gone bad (if `includeExpired`).
  - `0 ≤ d ≤ days` → use soon. Sort by `d`, then name.
  - Body text: cap at about 3 names per group, then "and N more". Keep it under about 180 characters, since iOS truncates long bodies.

### 3.5 Service worker additions (`sw.js`, both options)
```js
self.addEventListener('push', event => {
  let msg = {};
  try { msg = event.data ? event.data.json() : {}; } catch (e) {}
  // Must always show something: subscriptions are userVisibleOnly.
  const title = msg.title || 'Fridge';
  const options = {
    body: msg.body || 'Check what is going bad soon.',
    icon: new URL('fridge/icons/icon-192.png', self.registration.scope).href,
    badge: new URL('fridge/icons/icon-192.png', self.registration.scope).href,
    tag: 'fridge-daily',            // replaces yesterday's instead of stacking
    data: { url: new URL('fridge/', self.registration.scope).href }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || self.registration.scope;
  event.waitUntil((async () => {
    const wins = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = wins.find(w => w.url.startsWith(url));
    if (open) return open.focus();
    return clients.openWindow(url);
  })());
});
```
- Bump `CACHE_NAME` in the same PR.
- The fetch handler stays same-origin only. Push traffic doesn't go through `fetch`.

### 3.6 Files and docs to add
- `docs/fridge-notifications-plan.md`: this file. Update its status as work lands.
- `AGENTS.md`: a section on notifications covering:
  - the exception to "no cross-origin requests" (Option A, or Option B without Cloudflare hosting),
  - the server directory and how to deploy it,
  - secrets handling,
  - "never send a silent push".
- Server code lives in its own directory (`functions/` for A, `worker/` for B). It's never loaded by pages. Exclude it from static hosting where possible.

---

## 4. Option A: Firebase

**Services:**
- Cloud Firestore: storage,
- Cloud Functions (2nd gen) with `onSchedule`: the job,
- Firebase Cloud Messaging (FCM): the push,
- Firebase Authentication, anonymous: identity.

Cloud Storage is **not** needed, since photos stay on the device.

### 4.1 Architecture
```
Fridge page ──(Firebase SDK, vendored)──► Auth (anonymous) ─► ID token
     │                                     Firestore users/{uid}  ◄── rules: uid == auth.uid
     └─ getToken(messaging, {vapidKey, serviceWorkerRegistration: sw.js})
Cloud Function (hourly) ─Admin SDK─► Firestore (bypasses rules) ─► FCM ─► browser push ─► sw.js 'push'
```

### 4.2 Account and console setup (manual, one-off)
1. Create a **new** Firebase project, separate from metrordle's, so data and rules stay isolated.
2. Register a Web app to get the config object (`apiKey`, `projectId`, `messagingSenderId`, `appId`). These values aren't secret.
3. **Authentication:**
   - Enable the **Anonymous** provider.
   - Add the site's domain to **Authorized domains**.
4. **Firestore:** create the database in Native mode, choosing a region close to the users.
5. **Cloud Messaging:** generate a **Web Push certificate (VAPID key pair)** and note the public key.
6. **Upgrade to the Blaze plan,** which scheduled functions require. Attach a billing account and **create a budget alert** (for example $1).
7. Optional: **App Check** with reCAPTCHA Enterprise or v3 for the web app, then enforce it on Firestore.
8. Install the Firebase CLI locally and run `firebase login`.

### 4.3 Client changes (`fridge/index.html`)
- **Vendor the SDK** into `vendor/firebase/`, as metrordle does: app, auth, firestore and messaging.
  - Use the compat or modular browser bundles from a pinned `firebase` npm version, copied in by a one-off script.
  - Add a `package.json` that is only used to refresh the vendored copy, with `node_modules/` gitignored.
  - Add the files to `PRECACHE_PATHS` and bump `CACHE_NAME`.
  - **Lazy-load the SDK** only when notifications are enabled, or on load if they're already on, so users who never turn them on don't pay for it.
- **Enable flow:**
  1. `await signInAnonymously(auth)`
  2. `await Notification.requestPermission()`, which must come from the tap handler.
  3. `const token = await getToken(messaging, { vapidKey, serviceWorkerRegistration: await navigator.serviceWorker.ready })`
  4. `setDoc(doc(db, 'users', uid), { token, tz, hour, days, includeExpired, items, updatedAt: serverTimestamp() })`
- **Sync:** debounced `updateDoc(..., { items, updatedAt })` on every change, plus the retry rules from §3.3.
- **Disable:** `deleteToken(messaging)`, `deleteDoc(users/uid)`, and optionally sign out.
- **Token refresh:** call `getToken` on each load while enabled, and update the document if the token changed.
- **Messages:** use **data-only** messages, so our own `sw.js` push handler (§3.5) builds the notification and `firebase-messaging-sw.js` isn't needed.

### 4.4 Firestore data model and rules
- Document: `users/{uid}` containing `{ token, tz, hour, minute?, days, includeExpired, items: [{id, name, exp}], updatedAt, lastSentDate }`.
- `firestore.rules`:
```
rules_version = '2';
service cloud.firestore {
  match /databases/{db}/documents {
    match /users/{uid} {
      allow read, delete: if request.auth != null && request.auth.uid == uid;
      allow create, update: if request.auth != null && request.auth.uid == uid
        && request.resource.data.keys().hasOnly(['token','tz','hour','minute','days','includeExpired','items','updatedAt','lastSentDate'])
        && request.resource.data.items is list && request.resource.data.items.size() <= 500
        && request.resource.data.days is int && request.resource.data.days >= 0 && request.resource.data.days <= 14
        && request.resource.data.hour is int && request.resource.data.hour >= 0 && request.resource.data.hour <= 23;
    }
    // Everything else is denied by default.
  }
}
```
- `lastSentDate` is written by the function through the Admin SDK. Clients may echo it back but can't usefully forge it. Optionally deny client writes that change it.

### 4.5 Cloud Function (`functions/index.js`, Node 20, 2nd gen)
```js
const { onSchedule } = require('firebase-functions/v2/scheduler');
const admin = require('firebase-admin');
admin.initializeApp();

exports.dailyFridgeDigest = onSchedule({ schedule: 'every 1 hours', timeZone: 'UTC' }, async () => {
  const db = admin.firestore();
  const snap = await db.collection('users').get();   // small scale: scan; at scale, index by UTC send-hour
  const now = new Date();
  for (const doc of snap.docs) {
    const u = doc.data();
    const { hour, date } = localHourAndDate(now, u.tz);
    if (hour !== u.hour || u.lastSentDate === date) continue;
    const body = digest(u.items, date, u.days, u.includeExpired);  // shared pure function (§3.4)
    if (body) {
      try {
        await admin.messaging().send({ token: u.token, data: { title: 'Fridge', body } , webpush: { headers: { Urgency: 'normal', TTL: '21600' } } });
      } catch (e) {
        if (e.code === 'messaging/registration-token-not-registered') { await doc.ref.delete(); continue; }
        throw e;
      }
    }
    await doc.ref.update({ lastSentDate: date });
  }
});
```
- `firebase.json` includes `functions` and `firestore.rules`. `.firebaserc` names the project.
- **Deploy:** `firebase deploy --only functions,firestore:rules`. This is a manual step, as in metrordle. Rules must ship before, or together with, the client code that depends on them.
- **Clean up orphans** (anonymous users that vanished when data was cleared): delete `users/*` whose `updatedAt` is older than 60 days. Either use the same function or a Firestore TTL policy on an `expireAt` field.

### 4.6 Costs (from memory, so verify at <https://firebase.google.com/pricing>)
- **Blaze** is pay-as-you-go on a Cloud Billing account. It keeps the free Spark allowances, and **has no hard spending cap**: budget alerts notify but don't stop spending.
- **Rough free allowances:**
  - Firestore: 1 GiB stored; about 50K reads, 20K writes and 20K deletes a day.
  - Functions: about 2M invocations a month.
  - Cloud Scheduler: about 3 free jobs per billing account.
  - FCM and anonymous Auth: free at this scale.
- **Expected usage:** about 720 function runs a month and a few hundred reads and writes, so **$0**. The risk is a bug or abuse, hence the budget alert and App Check.

### 4.7 Pros and cons
- **Pros:**
  - Google handles identity (signed, short-lived ID tokens) and push delivery.
  - The rules engine enforces data isolation on Google's servers.
  - Proven pattern, with metrordle experience to draw on.
- **Cons:**
  - The Blaze plan needs a billing account, and it has no hard cap.
  - A large vendored SDK.
  - Unavoidable cross-origin calls to `*.googleapis.com`, which need a repo-rule exception.
  - Google lock-in.
  - Two places to deploy by hand: rules and functions.

### 4.8 Implementation steps (PR by PR)
1. **PR A1 (backend):**
   - `functions/` (index.js, the digest module with unit tests, package.json),
   - `firestore.rules`, `firebase.json`, `.firebaserc`,
   - Firestore emulator tests for the rules (§9).
   - No user-visible change. Deploy manually after merge.
2. **PR A2 (client):**
   - vendored SDK, the Daily summary UI, enable and disable flows, sync,
   - the `sw.js` push and notificationclick handlers,
   - precache entries and a `CACHE_NAME` bump.
3. **PR A3 (docs):**
   - the `AGENTS.md` section,
   - this plan's status updated,
   - the setup checklist moved into `docs/`.

---

## 5. Option B: Cloudflare (recommended)

**Services:**
- Cloudflare **Workers**: the API,
- **Cron Triggers**: the job,
- **D1**: SQLite storage.
- Optionally:
  - **Durable Objects** with alarms, for per-user exact timing,
  - **Turnstile**, for bot checks,
  - **Workers static assets or Pages**, to host the whole site.

Push is **standard Web Push** (VAPID, RFC 8030/8291/8292), sent directly from the Worker to the browser's push service (Apple, Google or Mozilla). FCM isn't involved.

### 5.1 Architecture
```
Fridge page ──fetch /api/* (Bearer device-secret)──► Worker ──► D1 users(id_hash, ...)
     └─ PushManager.subscribe({userVisibleOnly, applicationServerKey: VAPID public})
Worker cron (hourly) ──► D1 ──► Web Push (encrypt + VAPID JWT) ──► push service ──► sw.js 'push'
```

### 5.2 Hosting choice
- **B-1, recommended: move the static site to Cloudflare** (a Worker with static assets, or Pages). The Worker serves the repo's static files and handles `/api/*` on the **same origin**.
  - No CORS.
  - No exception to "no cross-origin requests".
  - Relative URLs keep working.
  - Use `.assetsignore` (or an assets directory) so `worker/`, `docs/` and `tools/` aren't served.
- **B-2: keep the current host.** Deploy the Worker on its own domain (for example `api.<domain>`, or `*.workers.dev`).
  - It needs CORS that allows only the site's origin.
  - `AGENTS.md` needs an exception for that one origin.

### 5.3 Account setup (manual, one-off)
1. Create a Cloudflare account (the Free plan needs no card). Install `wrangler` locally and run `wrangler login`.
2. `wrangler d1 create fridge`, then apply `worker/schema.sql`.
3. **Generate a VAPID key pair** (P-256):
   - public key → the client code (not secret),
   - private key → `wrangler secret put VAPID_PRIVATE_KEY`,
   - also set `VAPID_SUBJECT` (`mailto:` or `https:` contact; required by RFC 8292).
4. For B-1: point the domain at Cloudflare and configure the Worker's static assets. For B-2: add the custom domain route for the API.
5. Optional: create a Turnstile site key and store the secret key as a Worker secret.

### 5.4 Identity: device secret ("your own data only")
- On enable, the page generates `secret = 32 random bytes` (`crypto.getRandomValues`, base64url) and stores it in `localStorage['fridge.notify.v1']`, alongside the settings.
- Every API call sends `Authorization: Bearer <secret>`.
- The Worker computes `id_hash = SHA-256(secret)` and **only ever** reads or writes the row with that primary key.
  - No endpoint accepts a user ID or returns another row, so a request can only reach the data for the secret it holds.
  - The database stores hashes only, so a leaked D1 dump doesn't expose usable secrets.
- **Compared with Firebase:** the guarantee is our Worker code rather than Google's rules engine. It's small and auditable, but it must be tested (§9). The secret is long-lived (no expiry), so treat XSS as fatal: escape item names (already done) and never load third-party scripts.
- **Rotation:** `POST /api/rotate` (authenticated) re-keys the row. That's optional.

### 5.5 API (Worker)
| Method & path | Body | Effect |
|---|---|---|
| `POST /api/register` | `{subscription, tz, hour, minute?, days, includeExpired, items, turnstileToken?}` | Upserts the row for `id_hash`. Validates every field. |
| `PUT /api/items` | `{items}` | Replaces items. Max 500 items, names ≤ 80 chars (the UI's limit), `exp` as `YYYY-MM-DD`. |
| `PUT /api/settings` | `{tz, hour, minute?, days, includeExpired}` | Updates settings. |
| `PUT /api/subscription` | `{subscription}` | Replaces the push subscription (after `pushsubscriptionchange` or a re-subscribe). |
| `DELETE /api/me` | — | Deletes the row. |

- All endpoints:
  - reject requests without a well-formed bearer secret (401),
  - cap the body size (for example 64 KB),
  - return JSON errors.
- **Rate limiting:** a Workers rate-limiting binding keyed by `id_hash` and by IP for `register`.
- **Turnstile** on `register` if abuse shows up.

### 5.6 D1 schema (`worker/schema.sql`)
```sql
CREATE TABLE users (
  id_hash         TEXT PRIMARY KEY,      -- base64url SHA-256 of the device secret
  endpoint        TEXT NOT NULL,         -- push subscription endpoint
  p256dh          TEXT NOT NULL,         -- subscription keys
  auth            TEXT NOT NULL,
  tz              TEXT NOT NULL,         -- IANA timezone
  hour            INTEGER NOT NULL CHECK (hour BETWEEN 0 AND 23),
  minute          INTEGER NOT NULL DEFAULT 0,
  days            INTEGER NOT NULL DEFAULT 3 CHECK (days BETWEEN 0 AND 14),
  include_expired INTEGER NOT NULL DEFAULT 1,
  items           TEXT NOT NULL DEFAULT '[]',  -- JSON [{id,name,exp}]
  last_sent_date  TEXT,                  -- local YYYY-MM-DD of the last digest
  updated_at      INTEGER NOT NULL
);
```
- **Cleanup:** rows with `updated_at` older than 60 days, and rows whose push endpoint returns 404/410, are deleted by the cron.

### 5.7 Cron and sending (`worker/src/index.js`)
```js
export default {
  async fetch(req, env, ctx) { /* router for /api/* (B-1: else serve static assets) */ },
  async scheduled(event, env, ctx) {
    const { results } = await env.DB.prepare('SELECT * FROM users').all();   // small scale
    const now = new Date();
    for (const u of results) {
      const { hour, minute, date } = localTime(now, u.tz);
      if (hour !== u.hour || u.last_sent_date === date) continue;
      const body = digest(JSON.parse(u.items), date, u.days, !!u.include_expired);
      if (body) {
        const res = await sendWebPush(env, { endpoint: u.endpoint, keys: { p256dh: u.p256dh, auth: u.auth } },
                                      JSON.stringify({ title: 'Fridge', body }), { ttl: 6 * 3600, urgency: 'normal' });
        if (res.status === 404 || res.status === 410) {
          await env.DB.prepare('DELETE FROM users WHERE id_hash = ?').bind(u.id_hash).run();
          continue;
        }
      }
      await env.DB.prepare('UPDATE users SET last_sent_date = ? WHERE id_hash = ?').bind(date, u.id_hash).run();
    }
  }
};
```
- `wrangler.toml`: `[triggers] crons = ["0 * * * *"]`, the D1 binding, the static assets config (B-1), and a compatibility date.
- **`sendWebPush`:**
  - encrypts the payload with **aes128gcm** (RFC 8291): ECDH P-256 with the subscription's `p256dh`, HKDF with `auth`, then AES-128-GCM, all with WebCrypto,
  - signs a **VAPID JWT** with ES256 (RFC 8292), with `aud` set to the endpoint's origin and `exp` within 12 hours,
  - POSTs the payload to the endpoint with the `TTL`, `Urgency`, `Content-Encoding: aes128gcm` and `Authorization: vapid t=…, k=…` headers.
  - Either use a Workers-compatible Web Push library (the Node `web-push` package may not run on Workers, so check before relying on it), or write about 150 lines against WebCrypto.
  - Test it against a real Chrome subscription and a real iOS home-screen subscription.
- **Scale note:** at personal or household scale, one cron pass over all rows is fine. Each push costs about 1 ms of crypto. The Free plan's per-invocation CPU limit (from memory, about 10 ms) becomes the ceiling at around a few dozen users per run. Beyond that:
  - move to the paid plan, or
  - fan out through Queues, or
  - give each user a Durable Object that sets an alarm for its own next local send time (§5.9).

### 5.8 Client changes (`fridge/index.html`)
- **No SDK.** Use plain `fetch` and the browser's `PushManager`.
- **Enable flow** (from the tap):
  1. `Notification.requestPermission()`
  2. `reg = await navigator.serviceWorker.ready`
  3. `sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: VAPID_PUBLIC })`
  4. Create and store the secret.
  5. `POST /api/register`.
- **Sync:** debounced `PUT /api/items` on every change, plus the retry rules from §3.3.
- **Disable:** `sub.unsubscribe()`, `DELETE /api/me`, and remove the stored secret and settings.
- **`sw.js`:** the handlers from §3.5. Optionally also handle `pushsubscriptionchange`: re-subscribe and `PUT /api/subscription`, reading the secret from IndexedDB (the service worker can't read `localStorage`). If so, store the secret in IndexedDB rather than `localStorage`.
- **API base:** `'../api/'` for B-1 (relative to `fridge/`), or a configured absolute origin for B-2.

### 5.9 Variant: per-user Durable Object with alarms
- Each user is one Durable Object (SQLite-backed) holding their row.
- On register or update, it calls `storage.setAlarm(nextLocalSendTime)`. The `alarm()` handler sends the digest and sets the next alarm.
- **Pros:** exact minute-level timing, no hourly scan, and it scales naturally.
- **Cons:** more moving parts, and I haven't verified whether it's available on the Free plan.
- Only worth it with many users.

### 5.10 Costs (from memory, so verify at <https://developers.cloudflare.com/workers/platform/pricing/>)
- **Workers Free:** no card; about 100K requests a day, a handful of cron triggers, and a small CPU budget per invocation (about 10 ms).
- **Workers Paid:** about $5 a month if the limits are reached.
- **D1 free tier:** millions of rows read a day and about 100K written a day, with GBs of storage.
- **Static assets:** free.
- **Over the limit:** on Free, requests fail rather than bill, so there's no runaway-cost risk.
- **Expected usage:** about 720 cron runs a month and a few requests per user per day, so **$0**.

### 5.11 Pros and cons
- **Pros:**
  - no SDK on the page,
  - same-origin API if the site is hosted on Cloudflare,
  - no card on the Free plan,
  - standard Web Push with no Google dependency,
  - a small, auditable codebase.
- **Cons:**
  - We own the security-critical code (bearer-secret auth, Web Push crypto).
  - The secret is long-lived.
  - Free-plan CPU limits need care as users grow.
  - Moving hosting is a separate decision.

### 5.12 Implementation steps (PR by PR)
1. **PR B1 (backend):**
   - `worker/`: `wrangler.toml`, `schema.sql`, `src/index.js` (router, auth, validation, cron), `src/webpush.js`, `src/digest.js`,
   - unit tests (§9).
   - Deploy with `wrangler deploy` after merge (or set up a GitHub Action with an API-token secret).
2. **PR B2 (hosting, B-1 only):**
   - serve the site from the Worker's static assets,
   - `.assetsignore` for `worker/`, `docs/`, `tools/`,
   - verify that `sw.js`, manifests, the redirect stubs and the offline behaviour are unchanged,
   - switch DNS.
3. **PR B3 (client):**
   - the Daily summary UI, enable and disable flows, sync,
   - the `sw.js` handlers,
   - a `CACHE_NAME` bump.
4. **PR B4 (docs):** the `AGENTS.md` section and this plan's status.

---

## 6. Option C: no server, Chrome only (not recommended)
- Use **Periodic Background Sync** (`registration.periodicSync.register('fridge-digest', { minInterval: 24*60*60*1000 })`) from the installed PWA.
- `sw.js` reads the items (they'd need to move to IndexedDB, since service workers can't read `localStorage`), builds the digest and calls `showNotification`.
- **Why not:**
  - Chromium only, and only for installed apps.
  - The browser decides when, and how often, it runs.
  - **It doesn't work on iOS at all.**
- At most a fallback for Android users who don't want any data leaving the device.

---

## 7. Comparison

| | A: Firebase | B: Cloudflare | C: Periodic Sync |
|---|---|---|---|
| Works on iOS (home screen, 16.4+) | Yes | Yes | **No** |
| Timing reliability | Hourly (or finer) schedule | Hourly (or exact with DO alarms) | Browser's choice |
| Billing account | **Yes (Blaze)** | No (Free plan) | No |
| Hard cost cap | No (alerts only) | Yes (Free plan fails rather than bills) | n/a |
| Code on the page | Vendored Firebase SDK (hundreds of KB) | None (`fetch` and `PushManager`) | None |
| Cross-origin requests | Yes (googleapis): repo exception | None with B-1; one origin with B-2 | None |
| Identity | Anonymous Auth (signed, expiring ID tokens) | Device secret (hash-keyed rows) | n/a |
| Data isolation enforced by | Firestore rules (Google) | Our Worker code | n/a |
| Push delivery | FCM | Standard Web Push (own crypto or library) | Local |
| Data leaving the device | Names, dates, settings, FCM token | Names, dates, settings, push subscription | Nothing |
| Our security-critical code | Rules | Auth, validation, Web Push crypto | — |
| Deploy steps | `firebase deploy` (functions and rules) | `wrangler deploy` (+ D1 migrations) | — |
| Effort | ~3 PRs | ~3–4 PRs (4 with a hosting move) | 1 PR |

**Recommendation:** **Option B with B-1 hosting.** It has the best fit with the repo's rules (no SDK, same origin), no card is needed, and the costs are bounded. Choose A if you'd rather not own the authentication and push-encryption code.

---

## 8. Security and privacy

**Applies to A and B**
- **Data leaving the device:** item names and dates, settings, the push subscription or token. Photos never leave.
- **The project owner can read stored data,** through the Firebase console or the D1 console.
- **XSS is the main client-side risk.** All apps share one origin, so a script injection in any of them exposes the fridge's tokens or secret.
  - Keep escaping user text (Fridge's `esc()` already does).
  - Load no third-party scripts.
  - Consider a Content-Security-Policy meta tag.
- **Server-side validation:** caps on items count, name length, `days` and `hour`. Reject unknown fields.
- **Abuse:** anyone can register.
  - Rate-limit registration.
  - Add App Check (A) or Turnstile (B) if needed.
  - Budget alerts (A).
  - Delete stale rows.
- **Never send silent pushes.** Browsers revoke push permission for subscriptions that don't show notifications.
- **Optional end-to-end privacy for names:** the server only needs dates to decide.
  1. The page keeps an AES key on the device (IndexedDB, so the service worker can read it) and uploads `name` encrypted.
  2. The server sends counts plus the encrypted names in the push.
  3. The service worker decrypts them and composes the text.

  Neither the cloud provider nor the owner can read item names. If the key is lost, the stored names become unreadable, which is harmless: the device re-uploads them.

**A-specific**
- `request.auth.uid` comes from a Google-signed, one-hour ID token. Rules are evaluated on Google's servers for every client request.
- The Admin SDK in Cloud Functions **bypasses rules**. Never expose an HTTP function that returns user data. The scheduled function has no public URL.

**B-specific**
- Isolation depends on the Worker only ever addressing rows by `SHA-256(bearer secret)`.
  - Review this, and test it (§9).
  - Use constant-time comparisons where secrets are compared. Hash lookups avoid direct comparisons altogether.
- The VAPID private key and Turnstile secret live in Worker secrets, never in the repo.

---

## 9. Testing plan

**Unit tests (both options)**
- The `digest()` function:
  - empty list,
  - no `exp`,
  - exactly today, tomorrow, and N days out,
  - expired items with `includeExpired` off and on,
  - truncation and "and N more",
  - sorting.
- Local time and daylight saving:
  - a user in `Europe/Madrid` at 08:00 across the March and October changes,
  - `America/Los_Angeles`,
  - a UTC+5:30 zone,
  - `last_sent_date` preventing a second send in the same local day.

**Access-control tests**
- **A, with the Firestore emulator and `@firebase/rules-unit-testing`:**
  - Signed out: read and write to `users/x` are denied.
  - As `x`: read and write to `users/x` are allowed.
  - As `x`: read and write to `users/y` are denied.
  - Oversized or extra fields are denied.
- **B, with `wrangler dev`, Miniflare, or Vitest with the Workers pool:**
  - Requests without a bearer get 401.
  - Secret A can never read or modify the row for secret B.
  - Validation rejects bad `tz`, `hour`, `days`, item counts and name lengths.
  - `DELETE /api/me` removes only the caller's row.

**Web Push (B)**
- Encrypt with our implementation and verify against a real Chrome subscription: the notification appears.
- Check that 404 and 410 delete the row.

**End-to-end (Playwright, Chromium)**
- Enable notifications in `fridge/` with permission granted through the browser context, add items, and run the cron handler manually (`wrangler dev --test-scheduled` and `/__scheduled`, or invoke the function in the Firebase emulator).
- Assert that the service worker showed a notification (`registration.getNotifications()`) and that clicking it focuses `fridge/`.

**Manual, on real devices**
- iPhone (iOS 16.4 or later), Fridge added to the home screen:
  - The permission prompt appears from a tap.
  - The daily notification arrives at the chosen local time.
  - Tapping it opens Fridge.
  - Disabling stops it.
- The old `fridge-tracker/` home-screen install still works.
- Android Chrome, installed and not installed.

**Regression**
- The offline behaviour from `AGENTS.md` (§Testing) still works, and `Page.getInstallabilityErrors` is empty for every app.
- Fridge still works fully with notifications off and with the network unavailable.

---

## 10. Open decisions
1. **Option A or B,** and for B, **move hosting to Cloudflare (B-1) or keep the current host (B-2)?** Where is the site hosted today, and on which domain?
2. **Account:** a new Firebase project (A), or the Cloudflare account to use (B).
3. **For A:** OK to switch the project to Blaze (billing account, no hard cap)?
4. **Defaults:** send time (08:00?), horizon (3 days?), include already-expired items (yes?).
5. **Privacy:** encrypt item names end-to-end (§8), or store them as plain text?
6. **Deploys:** manual (`firebase deploy` / `wrangler deploy`) or a GitHub Action with a stored token?

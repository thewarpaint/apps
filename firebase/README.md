# Firebase

One Firebase project serves every app on the site. Each app keeps its data under its own top-level key in the Realtime Database, and everything else is closed. So far only Word Team (`words/`) uses it.

This folder isn't part of the site. Nothing here is precached or linked, and the apps never load it.

| File | What it is |
|---|---|
| `database.rules.json` | Realtime Database security rules: the only thing that stops one player writing another's data |
| `firebase.json` | Firebase CLI config: which rules file to deploy, plus emulator ports for the tests |
| `.firebaserc.example` | Copy to `.firebaserc` and set your project id (or run `npx firebase use --add`) |
| `package.json` | The Firebase CLI and the test tools. `node_modules/` is gitignored |
| `test/words.test.js` | Rules tests, run against the local emulator |

## One-off setup in the Firebase console

1. **Create the project** at <https://console.firebase.google.com>. Google Analytics isn't needed. Stay on the free **Spark** plan: nothing here needs Cloud Functions or billing.
2. **Register a web app:** Project settings → General → Your apps → Web (`</>`).
   - A name such as "apps" is enough. Skip Firebase Hosting, since the site stays on GitHub Pages.
   - Copy the `firebaseConfig` object it shows. It goes into the app's page (see [Web config](#web-config)).
3. **Turn on anonymous sign-in:** Build → Authentication → Get started → Sign-in method → **Anonymous** → Enable.
   - Authentication → Settings → **Authorized domains**: add `thewarpaint.github.io`. `localhost` is there by default, for local testing.
4. **Create the Realtime Database:** Build → Realtime Database → Create database.
   - **Location:** pick the one nearest the players (for example `us-central1` or `europe-west1`). It can't be changed later, and it decides the `databaseURL`.
   - Start in **locked mode**. The rules below replace that.
5. **Deploy the rules** from this folder:
   ```sh
   cd firebase
   npm install
   cp .firebaserc.example .firebaserc   # then put your project id in it
   npx firebase login
   npm run deploy                       # firebase deploy --only database
   ```
   Alternatively, paste `database.rules.json` into Realtime Database → Rules → Publish.
6. **Restrict the API key** (recommended): Google Cloud console → APIs & Services → Credentials → the "Browser key (auto created by Firebase)".
   - **Application restrictions:** Websites, adding `https://thewarpaint.github.io/*` and `http://localhost/*`.
   - The key isn't a secret: every visitor's browser gets it. The restriction only stops it being used from other sites. The rules are what protect the data.
7. **Optional:** set a usage alert under Usage and billing. On Spark, going over a limit pauses the database instead of costing money.

## Web config

The config is public and goes in the page as is:

```js
const firebaseConfig = {
  apiKey: "…",
  authDomain: "<project-id>.firebaseapp.com",
  databaseURL: "https://<project-id>-default-rtdb.<region>.firebasedatabase.app",
  projectId: "<project-id>",
  appId: "…"
};
```

- **`databaseURL`** must be there. It's shown at the top of the Realtime Database page.
- **No CDN:** the site's rule is no cross-origin requests for code. Vendor the SDK's ES modules into `vendor/firebase/` (app, auth and database), with its license. Talking to Firebase's servers is the one allowed exception, for multiplayer only.

## Word Team data model

```
words/
  rooms/{CODE}                    written by the host only
    host:      uid
    createdAt: ms
    phase:     "lobby" | "playing" | "won" | "done"
    topic:     "food" | "animals" | "vehicles"
    round:     0–9
    rounds:    [{ answer, options: [4 indices] }] × 10    word indices into TOPICS in the page
    startedAt: ms
  players/{CODE}/{uid}            each player writes their own; the host can remove anyone
    name:      1–12 characters
    avatar:    an emoji
    joinedAt:  ms
    online:    boolean, set false by onDisconnect()
  answers/{CODE}/{uid}            each player writes their own, overwritten every round
    round:     must equal the room's current round
    pick:      a word index
```

**What the rules enforce** (each point has a test):
- **Access:**
  - Signed-out visitors can read and write nothing.
  - Anything outside `words/` is closed.
  - Rooms can be read by code but not listed, so codes can't be harvested.
- **Rooms:**
  - A code is 4 capital letters, without I, L or O.
  - A taken code can't be claimed.
  - The creator must name themselves as host, and the host can't be changed.
  - Only the host writes the room: topic, start, rounds, phase, round.
- **Players:**
  - A player can join only while the room is in the lobby, so there are no late joiners.
  - Players already in can still update their own entry, for example `online`.
- **Answers:**
  - Accepted only from a player in the room, for themselves, while the phase is `playing` and for the current round.
  - Once a round is won, answers are refused until the host moves on.
- **Validation:** unknown fields and bad values are rejected everywhere.
- **Deleting:**
  - The host can remove a player, end the game, or clear the answers.
  - Anyone can delete a room older than 24 hours, plus the players and answers of a room that no longer exists or is that old.

**How the page should use it:**
- **Sign in:** call `signInAnonymously()` on load. The uid survives reloads in the same browser, so a reload rejoins the room.
- **Create a room:** pick a code and `set()` the room. If a code is taken but more than a day old, delete it with one multi-path `update()` and reuse it.
- **Start:** one multi-path `update()` that sets `answers/{CODE}: null` and the room's `phase`, `topic`, `round: 0`, `rounds` and `startedAt`.
- **Play:** each player `set()`s `answers/{CODE}/{uid}` to `{round, pick}`. Each phone counts the green and red players from `players` and `answers` itself.
- **Referee:** the host's phone alone writes `phase: "won"`, then the next `round` 1.8 s later (or `phase: "done"` after round 10). Skip writes the next round straight away.
- **End:** one multi-path `update()` setting `rooms/{CODE}`, `players/{CODE}` and `answers/{CODE}` to `null`. Every phone sees the room disappear and shows "The game has ended".
- **Presence:** `onDisconnect().update({online: false})` on your player entry, and `{online: true}` again on reconnect (`.info/connected`). It's undecided whether offline players still count towards "everyone is right". Counting only online ones means a sleeping phone can't hold up the round.

**Adding another app:** give it its own top-level key next to `words`, with its own rules and tests. The root `.read`/`.write: false` keeps everything else closed.

## Testing the rules

```sh
cd firebase
npm install
npm test
```

`npm test` starts the Realtime Database emulator, runs `test/*.test.js`, then stops it. It needs Java 11 or later. It uses the demo project id `demo-apps`, so it never touches the real project.

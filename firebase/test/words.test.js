// Word Team rules: run with `npm test` (starts the Realtime Database emulator).
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs"), path = require("node:path");
const { initializeTestEnvironment, assertSucceeds, assertFails } = require("@firebase/rules-unit-testing");
const { ref, set, update, remove, get } = require("firebase/database");

let env;
const db = uid => (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).database();
const R = "words/rooms/DUCK", P = "words/players/DUCK", A = "words/answers/DUCK";
const room = (o = {}) => ({ host: "mom", createdAt: Date.now(), phase: "lobby", round: 0, ...o });
const player = name => ({ name, avatar: "🐸", joinedAt: Date.now(), online: true });
const rounds = [{ answer: 3, options: [1, 3, 5, 7] }, { answer: 2, options: [2, 4, 6, 8] }];
const seed = async (data) => env.withSecurityRulesDisabled(c => set(ref(c.database()), data));
const lobby = () => seed({ words: { rooms: { DUCK: room() }, players: { DUCK: { mom: player("Mom"), ana: player("Ana") } } } });
const playing = (o = {}) => seed({ words: { rooms: { DUCK: room({ phase: "playing", topic: "animals", rounds, startedAt: Date.now(), ...o }) }, players: { DUCK: { mom: player("Mom"), ana: player("Ana") } } } });

before(async () => {
  env = await initializeTestEnvironment({ projectId: "demo-apps", database: { rules: fs.readFileSync(path.join(__dirname, "..", "database.rules.json"), "utf8"), host: "127.0.0.1", port: 9000 } });
});
after(() => env.cleanup());
beforeEach(() => env.clearDatabase());

test("everything outside words/ is closed", async () => {
  await assertFails(set(ref(db("mom"), "fridge/x"), 1));
  await assertFails(get(ref(db("mom"), "/")));
});
test("signed-out visitors can't read or write", async () => {
  await lobby();
  await assertFails(get(ref(db(), R)));
  await assertFails(set(ref(db(), "words/rooms/BEAR"), room({ host: "x" })));
});
test("rooms can't be listed, only read by code", async () => {
  await lobby();
  await assertFails(get(ref(db("ana"), "words/rooms")));
  await assertSucceeds(get(ref(db("ana"), R)));
});
test("anyone signed in can create a free room as its host", async () => {
  await assertSucceeds(set(ref(db("mom"), R), room()));
});
test("a room's host must be yourself, and the code 4 letters without I, L, O", async () => {
  await assertFails(set(ref(db("ana"), R), room()));
  await assertFails(set(ref(db("mom"), "words/rooms/DUCKS"), room()));
  await assertFails(set(ref(db("mom"), "words/rooms/LION"), room()));
});
test("a taken code can't be claimed", async () => {
  await lobby();
  await assertFails(set(ref(db("ana"), R), room({ host: "ana" })));
});
test("rooms reject unknown fields and bad values", async () => {
  await assertFails(set(ref(db("mom"), R), room({ extra: 1 })));
  await assertFails(set(ref(db("mom"), R), room({ phase: "party" })));
  await assertFails(set(ref(db("mom"), R), room({ round: 10 })));
});
test("only the host changes the room", async () => {
  await lobby();
  await assertSucceeds(update(ref(db("mom"), R), { topic: "animals" }));
  await assertFails(update(ref(db("ana"), R), { topic: "food" }));
  await assertFails(update(ref(db("ana"), R), { phase: "done" }));
  await assertFails(update(ref(db("mom"), R), { host: "ana" }));
});
test("the host starts the game with rounds and clears old answers in one update", async () => {
  await lobby();
  await env.withSecurityRulesDisabled(c => set(ref(c.database(), A + "/ana"), { round: 0, pick: 1 }));
  await assertSucceeds(update(ref(db("mom")), { [A]: null, [R + "/phase"]: "playing", [R + "/topic"]: "animals", [R + "/round"]: 0, [R + "/rounds"]: rounds, [R + "/startedAt"]: Date.now() }));
});
test("players join only in the lobby, as themselves", async () => {
  await lobby();
  await assertSucceeds(set(ref(db("leo"), P + "/leo"), player("Leo")));
  await assertFails(set(ref(db("leo"), P + "/zoe"), player("Zoe")));
  await assertFails(set(ref(db("leo"), "words/players/BEAR/leo"), player("Leo")));     // no such room
});
test("no late joiners, but players already in can update themselves", async () => {
  await playing();
  await assertFails(set(ref(db("leo"), P + "/leo"), player("Leo")));
  await assertSucceeds(update(ref(db("ana"), P + "/ana"), { online: false }));
});
test("player entries are validated", async () => {
  await lobby();
  await assertFails(set(ref(db("leo"), P + "/leo"), { name: "Leo" }));
  await assertFails(set(ref(db("leo"), P + "/leo"), player("A very long nickname")));
  await assertFails(set(ref(db("leo"), P + "/leo"), { ...player("Leo"), admin: true }));
});
test("the host can remove a player; players can't remove each other", async () => {
  await lobby();
  await assertFails(remove(ref(db("leo"), P + "/ana")));
  await assertSucceeds(remove(ref(db("mom"), P + "/ana")));
});
test("players answer only for themselves, the current round, while playing", async () => {
  await playing({ round: 1 });
  await assertSucceeds(set(ref(db("ana"), A + "/ana"), { round: 1, pick: 4 }));
  await assertFails(set(ref(db("ana"), A + "/mom"), { round: 1, pick: 2 }));
  await assertFails(set(ref(db("ana"), A + "/ana"), { round: 0, pick: 2 }));
  await assertFails(set(ref(db("leo"), A + "/leo"), { round: 1, pick: 2 }));         // not in the room
  await assertFails(set(ref(db("ana"), A + "/ana"), { round: 1, pick: "2" }));
});
test("no answers once the round is won", async () => {
  await playing({ phase: "won" });
  await assertFails(set(ref(db("ana"), A + "/ana"), { round: 0, pick: 3 }));
});
test("the host ends the game by deleting room, players and answers at once", async () => {
  await playing();
  await assertFails(update(ref(db("ana")), { [R]: null, [P]: null, [A]: null }));
  await assertSucceeds(update(ref(db("mom")), { [R]: null, [P]: null, [A]: null }));
});
test("anyone can delete a room left over for a day, and its leftovers", async () => {
  await seed({ words: { rooms: { DUCK: room({ createdAt: Date.now() - 2 * 86400000 }), BEAR: room() }, players: { DUCK: { ana: player("Ana") } } } });
  await assertFails(remove(ref(db("leo"), "words/rooms/BEAR")));
  await assertSucceeds(update(ref(db("leo")), { [R]: null, [P]: null, [A]: null }));
});

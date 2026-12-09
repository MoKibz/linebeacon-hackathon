const assert = require("node:assert/strict");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { test } = require("node:test");

test("a shared source is listed and downloadable only in its lesson room", async (t) => {
  const server = spawn(process.execPath, ["server.js"], {
    cwd: path.resolve(__dirname, ".."),
    env: { PORT: "0", SystemRoot: process.env.SystemRoot },
    stdio: ["ignore", "pipe", "pipe"]
  });
  t.after(() => server.kill());
  const [startup] = await Promise.race([
    once(server.stdout, "data"),
    once(server, "exit").then(([code]) => { throw new Error(`Server exited with ${code}`); })
  ]);
  const base = startup.toString().trim().match(/http:\/\/localhost:\d+/)[0];
  const id = "12345678-1234-4234-a234-123456789abc";
  const file = new File(["The bridge connects the two courtyards."], "Architecture notes.txt");
  const data = new FormData();
  data.append("files", file);
  const list = (room) => fetch(`${base}/api/materials?room=${room}`).then((response) => response.json());
  assert.deepEqual(await list("student-room"), { materials: [] });
  const target = `${base}/api/materials?room=student-room&id=${id}&mode=document`;
  const published = await fetch(target, { method: "POST", body: data });
  assert.equal(published.status, 201);
  const received = await list("student-room");
  assert.equal(received.materials.length, 1);
  assert.equal(received.materials[0].name, "Architecture notes.txt");
  const retry = await fetch(target, { method: "POST", body: data });
  assert.equal(retry.status, 200);
  assert.equal((await list("student-room")).materials.length, 1);
  assert.deepEqual(await list("other-room"), { materials: [] });
  const download = await fetch(base + received.materials[0].files[0].url);
  assert.equal(download.status, 200);
  assert.match(download.headers.get("content-disposition"), /^attachment/);
  assert.equal(await download.text(), "The bridge connects the two courtyards.");
  const blocked = await fetch(base + received.materials[0].files[0].url.replace("student-room", "other-room"));
  assert.equal(blocked.status, 404);
  const note = await fetch(base + "/api/cues", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      room: "student-room",
      reference: {
        kind: "document", sourceId: id, pageIndex: 2, blockIndex: 4,
        targetId: "document-cue", label: "Architecture notes", excerpt: "The bridge connects the two courtyards."
      },
      text: "A shared link between the courtyards.",
      notes: ""
    })
  }).then((response) => response.json());
  assert.equal(note.cue.reference.kind, "document");
  assert.equal(note.cue.reference.sourceId, id);
  assert.equal(note.cue.reference.pageIndex, 2);
  assert.equal(note.cue.reference.blockIndex, 4);
});

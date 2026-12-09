const assert = require("node:assert/strict");
const { once } = require("node:events");
const { spawn } = require("node:child_process");
const path = require("node:path");
const { test } = require("node:test");

const captureModule = () => import("../public/lecture.mjs");
const code = {
  targetId: "code-line-8",
  label: "Search.java, line 8",
  kind: "code",
  excerpt: "return results.subList(0, results.size() - 1);",
  spokenHints: "sub list; exclusive end; final match; last result; subtracting one"
};
const table = {
  targetId: "table-cell-trial-b-completion",
  label: "Results table, Trial B · Completion",
  kind: "table",
  excerpt: "Trial B · Completion: 7 / 8",
  spokenHints: "trial b; seven out of eight"
};
const slide = {
  targetId: "slide-architecture-1-point",
  label: "Architecture · Slide 1",
  kind: "slide",
  excerpt: "Highlighted slide area",
  snapshot: "data:image/jpeg;base64,/9j/2Q=="
};

test("capture waits for the highlighted topic and keeps the matching sentence", async () => {
  const { createLectureCapture } = await captureModule();
  const capture = createLectureCapture();
  capture.select(code);
  capture.receiveSpeech("We will take a break in five minutes.");
  assert.equal(capture.active.phase, "armed");
  assert.equal(capture.active.notes, "");
  capture.receiveSpeech("Subtracting one drops the final match.");
  capture.receiveSpeech("Use the full size to keep it.");
  capture.review();
  assert.equal(capture.active.phase, "review");
  assert.equal(capture.active.notes, "Subtracting one drops the final match. Use the full size to keep it.");
  assert.match(capture.active.summary, /Subtracting one/);
});

test("a highlighted table cell can be recognised from how it is spoken", async () => {
  const { createLectureCapture } = await captureModule();
  const capture = createLectureCapture();
  capture.select(table);
  capture.receiveSpeech("Trial A finished with no missing items.");
  assert.equal(capture.active.phase, "armed");
  capture.receiveSpeech("Trial B had seven out of eight.");
  assert.equal(capture.active.phase, "capturing");
  assert.equal(capture.active.notes, "Trial B had seven out of eight.");
});

test("a voice command starts capture without putting the command in the notes", async () => {
  const { createLectureCapture } = await captureModule();
  const capture = createLectureCapture();
  capture.select(code);
  capture.receiveSpeech("Start key. This boundary is too short.");
  assert.equal(capture.active.phase, "capturing");
  assert.equal(capture.active.notes, "This boundary is too short.");
  capture.review();
  capture.receiveSpeech("We should take a break.");
  assert.equal(capture.active.notes, "This boundary is too short.");
});

test("the spoken cursor command attaches an explanation to a slide point", async () => {
  const { createLectureCapture, spokenCueAction } = await captureModule();
  const capture = createLectureCapture();
  assert.equal(spokenCueAction("Start cue. The tower overlooks the courtyard."), "start");
  capture.select(slide);
  capture.receiveSpeech("Start cue. The tower overlooks the courtyard.");
  assert.equal(capture.active.phase, "capturing");
  assert.equal(capture.active.notes, "The tower overlooks the courtyard.");
  capture.receiveSpeech("Stop cue.");
  assert.equal(capture.active.phase, "review");
  capture.leave();
  capture.receiveSpeech("Unrelated speech on the next slide.");
  assert.equal(capture.active, null);
  assert.equal(capture.pending[0].reference.targetId, slide.targetId);
  assert.equal(capture.pending[0].notes, "The tower overlooks the courtyard.");
});

test("switching highlights saves the earlier draft under its original reference", async () => {
  const { createLectureCapture } = await captureModule();
  const capture = createLectureCapture();
  capture.select(code);
  capture.receiveSpeech("Subtracting one drops the final match.");
  capture.select(table);
  assert.equal(capture.active.notes, "");
  capture.receiveSpeech("Start key. One observation is missing.");
  capture.select(code);
  assert.equal(capture.active.phase, "review");
  assert.equal(capture.active.notes, "Subtracting one drops the final match.");
  capture.active.phase = "published";
  capture.receiveSpeech("Add key.");
  assert.equal(capture.active.phase, "armed");
  assert.equal(capture.active.notes, "");
});

test("a presenter can clear a draft in place, then discard it before publishing", async () => {
  const { createLectureCapture } = await captureModule();
  const capture = createLectureCapture();
  capture.select(code);
  capture.receiveSpeech("Start cue. The original explanation.");
  capture.review();
  assert.equal(capture.clear(), true);
  assert.equal(capture.active.reference.targetId, code.targetId);
  assert.equal(capture.active.phase, "armed");
  assert.equal(capture.active.notes, "");
  assert.equal(capture.active.summary, "");
  capture.receiveSpeech("Start cue. This explanation will be discarded.");
  assert.equal(capture.discard(), true);
  capture.select(table);
  assert.equal(capture.pending.length, 0);
  capture.select(code);
  assert.equal(capture.active.notes, "");
});

test("a stopped live cue stays shared and can receive more speech when restarted", async () => {
  const { createLectureCapture, studentCueNote } = await captureModule();
  const capture = createLectureCapture();
  capture.select(slide);
  assert.equal(studentCueNote(capture.active), null);
  capture.start();
  capture.receiveSpeech("The tower overlooks the courtyard.");
  assert.deepEqual(studentCueNote(capture.active), {
    text: "The tower overlooks the courtyard.", notes: "The tower overlooks the courtyard.", live: true
  });

  capture.review();
  assert.equal(studentCueNote(capture.active).live, false);
  capture.start();
  capture.receiveSpeech("Guards can see the main entrance.");
  assert.deepEqual(studentCueNote(capture.active), {
    text: "The tower overlooks the courtyard. Guards can see the main entrance.",
    notes: "The tower overlooks the courtyard. Guards can see the main entrance.",
    live: true
  });
  capture.clear();
  assert.equal(studentCueNote(capture.active), null);
});

test("presenter controls leave published cue state intact", async () => {
  const { createLectureCapture } = await captureModule();
  const capture = createLectureCapture();
  capture.select(code);
  capture.receiveSpeech("Start cue. This was published.");
  capture.review();
  capture.active.phase = "published";
  assert.equal(capture.clear(), false);
  assert.equal(capture.discard(), false);
  assert.equal(capture.active.notes, "This was published.");
});

async function startServer(t) {
  const server = spawn(process.execPath, ["server.js"], {
    cwd: path.resolve(__dirname, ".."),
    env: { PORT: "0", SystemRoot: process.env.SystemRoot },
    stdio: ["ignore", "pipe", "pipe"]
  });
  t.after(() => server.kill());
  const [startup] = await Promise.race([
    once(server.stdout, "data"),
    once(server, "exit").then(([exitCode]) => { throw new Error(`Server exited with ${exitCode}`); })
  ]);

  return startup.toString().trim().match(/http:\/\/localhost:\d+/)[0];
}

test("students receive the approved summary and full notes through the cue feed", async (t) => {
  const base = await startServer(t);
  const summary = "Use the full size to keep the final match.";
  const notes = "The end index is exclusive. The current line drops the last match.";
  const response = await fetch(`${base}/api/cues`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ room: "lecture-test", reference: code, text: summary, notes })
  });
  assert.equal(response.status, 201);
  const { cue } = await response.json();
  const feed = await fetch(`${base}/api/cues?room=lecture-test`).then((result) => result.json());
  const published = feed.cues.find((item) => item.id === cue.id);
  assert.equal(published.text, summary);
  assert.equal(published.notes, notes);
  assert.equal(published.reference.targetId, "code-line-8");
  assert.equal(published.reference.spokenHints, undefined);

  const slideResponse = await fetch(`${base}/api/cues`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      room: "lecture-test", reference: slide, text: "The tower overlooks the courtyard.", notes: ""
    })
  });
  assert.equal(slideResponse.status, 201);
  const newNotes = await fetch(`${base}/api/cues?room=lecture-test&after=${cue.id}`).then((result) => result.json());
  assert.equal(newNotes.cues.length, 1);
  assert.equal(newNotes.cues[0].reference.kind, "slide");
  assert.equal(newNotes.cues[0].reference.snapshot, slide.snapshot);
});

test("students receive live cue changes and removals without a separate publish", async (t) => {
  const base = await startServer(t);
  const room = "live-cue-test";
  const id = "73dd797d-25b0-4ef9-967a-a66ec081d254";
  const writer = "9823ed48-03f6-4aec-ac45-fac61b554e6d";
  const write = (method, fields) => fetch(`${base}/api/cues`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ room, id, writer, ...fields })
  });
  const poll = (since = 0, targetRoom = room) =>
    fetch(`${base}/api/cues?room=${targetRoom}&since=${since}`).then((response) => response.json());

  const first = await write("PUT", {
    reference: slide, text: "The tower overlooks the courtyard.", notes: "The tower overlooks the courtyard.", live: true
  });
  assert.equal(first.status, 200);
  const live = await poll();
  assert.equal(live.cues.length, 1);
  assert.equal(live.cues[0].id, id);
  assert.equal(live.cues[0].live, true);
  assert.equal(live.cues[0].writer, undefined);
  assert.equal((await poll(0, "other-room")).cues.length, 0);

  const rejected = await write("DELETE", { writer: "da8901df-eedd-486a-8703-0b555540763a" });
  assert.equal(rejected.status, 403);
  assert.equal((await poll(live.revision)).cues.length, 0);

  const final = await write("PUT", {
    reference: slide, text: "The tower overlooks the gate.", notes: "The tower overlooks the gate. Guards can see the entrance.", live: false
  });
  assert.equal(final.status, 200);
  const updated = await poll(live.revision);
  assert.equal(updated.cues.length, 1);
  assert.equal(updated.cues[0].id, id);
  assert.equal(updated.cues[0].live, false);
  assert.equal(updated.cues[0].text, "The tower overlooks the gate.");
  assert.match(updated.cues[0].notes, /Guards can see the entrance/);
  assert.equal((await poll()).cues.length, 1);

  assert.equal((await write("DELETE")).status, 200);
  const removed = await poll(updated.revision);
  assert.deepEqual(removed.cues, []);
  assert.deepEqual(removed.removed, [id]);
  assert.equal((await poll()).cues.length, 0);
});

test("student presentation streams only the active room scene and accepts late viewers", async (t) => {
  const base = await startServer(t);
  const writer = "9823ed48-03f6-4aec-ac45-fac61b554e6d";
  const scene = {
    kind: "slide", image: slide.snapshot, label: "Architecture · Slide 2",
    sourceId: "architecture", pageIndex: 1, rects: [{ x: 0.2, y: 0.3, width: 0.4, height: 0.1 }]
  };
  const abort = new AbortController();
  t.after(() => abort.abort());
  async function subscribe(room) {
    const response = await fetch(`${base}/api/presentation?room=${room}`, { signal: abort.signal });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /^text\/event-stream/);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    return async () => {
      while (!buffer.includes("\n\n")) {
        const { value, done } = await reader.read();
        assert.equal(done, false);
        buffer += value;
      }
      const split = buffer.indexOf("\n\n");
      const message = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      const [event, data] = message.split("\n");
      return [event.slice(7), JSON.parse(data.slice(6))];
    };
  }
  async function send(update) {
    const response = await fetch(`${base}/api/presentation?room=projected`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ writer, ...update })
    });
    assert.equal(response.status, 204);
  }

  const student = await subscribe("projected");
  assert.deepEqual(await student(), ["scene", null]);
  await send({ scene });
  assert.deepEqual(await student(), ["scene", scene]);
  const pointer = { x: 0.65, y: 0.3 };
  await send({ pointer });
  assert.deepEqual(await student(), ["pointer", pointer]);
  const late = await subscribe("projected");
  assert.deepEqual(await late(), ["scene", scene]);
  assert.deepEqual(await late(), ["pointer", pointer]);
  assert.deepEqual(await (await subscribe("another-room"))(), ["scene", null]);
  await send({ ended: true });
  assert.deepEqual(await student(), ["scene", null]);
});

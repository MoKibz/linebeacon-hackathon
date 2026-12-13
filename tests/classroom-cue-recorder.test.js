const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: nextTick } = require("node:timers/promises");

test("stopping a cue posts its transcript once at the point selected when recording started", async (t) => {
  const { setupCueRecorder } = await import("../public/classroom-cue-recorder.mjs");
  const controls = new Map(["#record-classroom-cue", "#discard-cue-recording", "#cue-recording-status"]
    .map((id) => [id, Object.assign(new EventTarget(), { setAttribute() {} })]));
  const original = { document: global.document, window: global.window, Worker: global.Worker };
  t.after(() => Object.assign(global, original));
  global.document = { querySelector: (id) => controls.get(id) };
  global.window = Object.assign(new EventTarget(), { setTimeout, clearTimeout });
  global.Worker = class extends EventTarget {
    postMessage({ id, type, samples }) {
      if (type !== "transcribe") return;
      assert.equal(samples.length, 3200);
      this.dispatchEvent(new MessageEvent("message", { data: { id, text: "The loop visits every element." } }));
    }
    terminate() {}
  };

  let frame;
  let saved = 0;
  let closed = 0;
  const attempts = [];
  const chooseReference = setupCueRecorder({
    microphone: {
      async subscribe(listener) {
        frame = listener;
        return { sampleRate: 16000, close: () => closed++ };
      }
    },
    async publish(item) {
      attempts.push({ id: item.id, reference: item.reference, note: item.note });
      if (attempts.length === 1) throw Object.assign(new Error("Temporary outage"), { status: 503 });
    },
    onSaved: () => saved++
  });
  const button = controls.get("#record-classroom-cue");
  const click = () => button.dispatchEvent(new Event("click"));
  assert.equal(button.disabled, true);
  const reference = { targetId: "code-line-8", label: "Line 8" };
  chooseReference(reference);
  click();
  await nextTick();
  assert.equal(button.textContent, "Stop cue");
  frame(new Float32Array(3200).fill(0.1));
  chooseReference({ targetId: "code-line-9", label: "Line 9" });
  assert.equal(attempts.length, 0);
  click();
  await nextTick();
  assert.equal(closed, 1);
  assert.equal(saved, 1);
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.deepEqual(attempts[0].reference, reference);
  assert.equal(attempts[0].note.notes, "The loop visits every element.");

  click();
  await nextTick();
  frame(new Float32Array(3200));
  click();
  await nextTick();
  assert.equal(attempts.length, 2);
  assert.match(controls.get("#cue-recording-status").textContent, /No speech/);
});

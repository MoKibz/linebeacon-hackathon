const assert = require("node:assert/strict");
const { test } = require("node:test");

test("a PDF text selection anchors the selected line in page coordinates", async () => {
  const { slideTextPosition } = await import("../public/slide-text.mjs");
  const page = { left: 100, top: 200, right: 500, bottom: 400, width: 400, height: 200 };
  const selection = slideTextPosition("  Start with the\n east tower.  ", [
    { left: 125, top: 230, right: 305, bottom: 250 },
    { left: 125, top: 252, right: 197, bottom: 272 }
  ], page);
  assert.equal(selection.excerpt, "Start with the east tower.");
  assert.equal(selection.rects.length, 2);
  assert.equal(selection.rects[0].x, 0.0625);
  assert.equal(selection.rects[1].y, 0.26);
  assert.equal(selection.x, 0.2875);
  assert.equal(selection.y, 0.2);
  assert.equal(slideTextPosition("  ", [], page), null);
});

test("PDF code lines combine separately rendered line numbers and text", async () => {
  const { pdfGuideAnchors } = await import("../public/slide-text.mjs");
  const anchors = pdfGuideAnchors([
    { text: "7", rect: { left: 120, right: 125, top: 260, bottom: 272 } },
    { text: "return", rect: { left: 150, right: 196, top: 258, bottom: 274 } },
    { text: "results;", rect: { left: 208, right: 267, top: 258, bottom: 274 } },
    { text: "8", rect: { left: 120, right: 125, top: 280, bottom: 292 } },
    { text: "}", rect: { left: 137, right: 147, top: 278, bottom: 294 } }
  ], { left: 100, top: 200, width: 400, height: 200 });
  assert.deepEqual(anchors.map(({ text }) => text), ["7 return results;", "8 }"]);
  assert.ok(Math.abs(anchors[0].y - 0.33) < 0.001);
  assert.ok(anchors[0].x > 0.125 && anchors[0].x < 0.418);
});

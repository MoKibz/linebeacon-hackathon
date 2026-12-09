export const NOTE_LIMIT = 12000;
const cueCommand = /^(?:hey beacon[\s,]+)?(add|start|review|stop)\s+(?:cue|key|queue|q)\b[\s,.!:;?-]*/i;

export function spokenCueAction(transcript) {
  return transcript.trim().match(cueCommand)?.[1].toLowerCase();
}

export function roomFromSearch(search) {
  return (new URLSearchParams(search).get("room") || "lab-101").slice(0, 80);
}

export function highlightStorageKey(roomId) {
  return `linebeacon:highlight:${roomId}`;
}

function spokenWords(text) {
  return text.replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function matchesTopic(reference, speech) {
  const spoken = ` ${spokenWords(speech)} `;
  const hints = (reference.spokenHints || "").split(";").map(spokenWords).filter(Boolean);
  if (hints.some((hint) => spoken.includes(` ${hint} `))) return true;

  const commonWords = new Set(["from", "line", "return", "results", "table", "this", "that", "will", "with"]);
  const terms = new Set(spokenWords(reference.excerpt).split(" ")
    .filter((word) => word.length >= 4 && !commonWords.has(word)));
  const overlap = [...terms].filter((term) => spoken.includes(` ${term} `));
  return overlap.length >= 2;
}

function summariseNotes(notes) {
  const sentences = notes.trim().replace(/\s+/g, " ").split(/(?<=[.!?])\s+/);
  const summary = sentences.slice(0, 2).join(" ");
  return summary.length <= 360 ? summary : `${summary.slice(0, 357).trimEnd()}…`;
}

export function studentCueNote(item) {
  if (item?.phase !== "capturing" && item?.phase !== "review") return null;
  const notes = item.notes.trim();
  const text = item.summary.trim() || summariseNotes(notes);
  return text ? { text, notes, live: item.phase === "capturing" } : null;
}

export function createLectureCapture() {
  const drafts = new Map();
  let active = null;

  function review() {
    if (!active || active.phase === "published") return;
    active.phase = "review";
    if (!active.summary) active.summary = summariseNotes(active.notes);
  }

  function arm() {
    if (!active || active.phase !== "published") return;
    Object.assign(active, { phase: "armed", notes: "", summary: "" });
  }

  function start() {
    arm();
    if (active?.phase === "review" && active.summary === summariseNotes(active.notes)) {
      active.summary = "";
    }
    if (active?.phase === "armed" || active?.phase === "review") active.phase = "capturing";
  }

  return {
    get active() { return active; },
    get pending() {
      return [...drafts.values()].filter((item) =>
        item !== active && item.phase === "review" && (item.notes.trim() || item.summary.trim()));
    },
    select(reference) {
      if (active?.reference.targetId === reference.targetId) return;
      if (active?.phase === "capturing" || (active?.phase === "armed" && active.notes.trim())) review();
      if (!drafts.has(reference.targetId)) {
        drafts.set(reference.targetId, { reference, phase: "armed", notes: "", summary: "" });
      }
      active = drafts.get(reference.targetId);
    },
    leave() {
      if (active?.phase === "capturing" || (active?.phase === "armed" && active.notes.trim())) review();
      active = null;
    },
    arm,
    start,
    review,
    clear() {
      if (!active || active.phase === "published") return false;
      Object.assign(active, { phase: "armed", notes: "", summary: "" });
      return true;
    },
    discard() {
      if (!active || active.phase === "published") return false;
      drafts.delete(active.reference.targetId);
      active = null;
      return true;
    },
    receiveSpeech(transcript) {
      if (!active) return;
      let speech = transcript.trim();
      const command = speech.match(cueCommand);
      if (command) {
        switch (command[1].toLowerCase()) {
          case "add": arm(); break;
          case "start": start(); break;
          default: review(); break;
        }
        speech = speech.slice(command[0].length).trim();
      }
      if (!speech) return;
      if (active.phase === "armed" && (["slide", "document"].includes(active.reference.kind) || matchesTopic(active.reference, speech))) start();
      if (active.phase === "capturing") active.notes = `${active.notes} ${speech}`.trim().slice(0, NOTE_LIMIT);
    }
  };
}

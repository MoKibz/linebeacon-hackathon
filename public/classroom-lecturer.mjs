import { studentCueNote } from "./lecture.mjs";
import { setupCueRecorder } from "./classroom-cue-recorder.mjs";

export function setupClassroomLecturer(room, { openReference, showToast, onSaved, microphone }) {
  const panel = document.querySelector("#point-capture");
  const editor = document.querySelector("#cue-editor");
  const referencePreview = document.querySelector("#point-reference");
  const notes = document.querySelector("#point-notes");
  const summary = document.querySelector("#point-summary");
  const save = document.querySelector("#publish-classroom-note");
  const remove = document.querySelector("#remove-classroom-note");
  const heading = document.querySelector("#capture-heading");
  let draft;
  let saving = false;

  async function sendNote(method, item, note) {
    const response = await fetch("/api/cues", {
      method, headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(12000),
      body: JSON.stringify({ room, id: item.id, ...(note && { ...note, reference: item.reference }) })
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      const error = new Error(data.error || "Could not save the lesson note.");
      error.status = response.status;
      throw error;
    }
  }

  const setRecordingReference = setupCueRecorder({
    microphone, publish: (item) => sendNote("PUT", item, item.note), onSaved
  });

  document.querySelector("#summary-editor").hidden = false;
  document.querySelector("#discard-note").textContent = "Close editor";
  notes.disabled = false;
  notes.placeholder = "Type the explanation for your students.";
  save.hidden = false;

  function edit(item, focus = false) {
    draft = item;
    setRecordingReference(item?.reference);
    panel.hidden = editor.hidden = !item;
    if (!item) return;
    heading.textContent = item.published ? "Edit lesson note" : "New lesson note";
    referencePreview.textContent = item.reference.label;
    notes.value = item.notes || "";
    summary.value = item.summary || "";
    save.textContent = item.published ? "Save changes" : "Publish note";
    remove.hidden = !item.published;
    if (focus) notes.focus();
  }

  async function submit(method) {
    if (!draft || saving) return;
    const item = draft;
    const deleting = method === "DELETE";
    const note = studentCueNote({ phase: "review", notes: notes.value, summary: summary.value });
    if (!deleting && !note) {
      showToast("Enter an explanation before publishing.");
      notes.focus();
      return;
    }
    if (deleting && !window.confirm("Delete this published note from the classroom?")) return;
    saving = save.disabled = remove.disabled = true;
    try {
      await sendNote(method, item, deleting ? null : note);
      if (draft === item) {
        if (deleting) edit(null);
        else {
          item.published = true;
          heading.textContent = "Edit lesson note";
          save.textContent = "Save changes";
          remove.hidden = false;
        }
      }
      showToast(deleting ? "Lesson note deleted." : "Lesson note saved for students.");
      onSaved();
    } catch (error) {
      showToast(error.message || "Could not save the lesson note.");
    } finally {
      saving = save.disabled = remove.disabled = false;
    }
  }

  save.addEventListener("click", () => submit("PUT"));
  remove.addEventListener("click", () => submit("DELETE"));

  return {
    select(reference) {
      if (draft?.reference.targetId === reference.targetId) return;
      edit({ id: crypto.randomUUID(), reference });
    },
    editSaved(cue) {
      openReference(cue, false);
      edit({ id: cue.id, reference: cue.reference, notes: cue.notes, summary: cue.text, published: true }, true);
    },
    cueAction: () => "Write note",
    runCueAction: () => notes.focus(),
    leave: () => edit(null),
    discard() {
      edit(null);
      return true;
    },
    clear() {
      notes.value = summary.value = "";
      notes.focus();
    }
  };
}

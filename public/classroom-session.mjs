import { offerClassroomOnboarding } from "./classroom-onboarding.mjs";

export async function openClassroomSession(page) {
  const room = page.searchParams.get("room") || "coding-demo";
  const endpoint = "/api/session?" + new URLSearchParams({ room });
  const panel = document.querySelector("#classroom-sign-in");
  const status = document.querySelector("#classroom-sign-in-status");
  const form = document.querySelector("#classroom-sign-in-form");
  const password = document.querySelector("#classroom-password");
  const classroomUrl = (target) => "/?" + new URLSearchParams({ view: target, room });

  async function signOut() {
    try {
      const response = await fetch(endpoint, { method: "DELETE" });
      if (!response.ok) throw new Error();
      window.location.reload();
    } catch {
      panel.hidden = false;
      form.hidden = true;
      status.textContent = "LineBeacon couldn’t sign out. Try again.";
    }
  }

  try {
    const response = await fetch(endpoint, { cache: "no-store" });
    if (response.status === 503) {
      const details = await response.json();
      if (details.status === "setup_required" && Array.isArray(details.settings)) {
        panel.hidden = false;
        form.hidden = true;
        status.textContent = "The classroom needs these Vercel environment settings: " + details.settings.join(", ") + ".";
        return false;
      }
    }
    if (!response.ok) throw new Error();
    const session = await response.json();
    if (session.mode !== "supabase") return true;
    if (session.canRead) {
      const view = page.searchParams.get("view");
      const preferredView = session.role === "lecturer" ? "lecturer" : "student";
      if (view === "lecturer" && session.role !== "lecturer") {
        panel.hidden = false;
        form.hidden = true;
        status.textContent = "This account has student access. Sign in with a lecturer account to teach.";
        const studentLink = document.querySelector("#classroom-student-link");
        studentLink.href = classroomUrl("student");
        studentLink.hidden = false;
        const button = document.querySelector("#classroom-sign-out-denied");
        button.hidden = false;
        button.addEventListener("click", signOut);
        return false;
      }
      if (!["lecturer", "student"].includes(view) || !page.searchParams.has("room")) {
        window.location.replace(classroomUrl(view === "student" ? "student" : preferredView));
        return false;
      }
      document.body.dataset.classroomMode = "supabase";
      document.body.dataset.classroomRole = session.role;
      if (session.role === "lecturer") {
        const switchView = document.querySelector("#classroom-switch-view");
        switchView.href = classroomUrl(view === "lecturer" ? "student" : "lecturer");
        switchView.textContent = view === "lecturer" ? "Student view" : "Teaching view";
        switchView.hidden = false;
      }
      const button = document.querySelector("#classroom-sign-out");
      button.hidden = false;
      button.addEventListener("click", signOut);
      return true;
    }
    if (session.signedIn) {
      panel.hidden = false;
      form.hidden = true;
      status.textContent = "This account is not assigned to this classroom.";
      const button = document.querySelector("#classroom-sign-out-denied");
      button.hidden = false;
      button.addEventListener("click", signOut);
      return false;
    }
  } catch {
    panel.hidden = false;
    form.hidden = true;
    status.textContent = "LineBeacon couldn’t check access. Refresh to try again.";
    return false;
  }

  const getChosenView = offerClassroomOnboarding(page, room);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button");
    button.disabled = true;
    status.textContent = "Signing in…";
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: document.querySelector("#classroom-email").value, password: password.value })
      });
      if (response.ok) {
        const view = getChosenView();
        if (view) window.location.replace(classroomUrl(view));
        else window.location.reload();
        return;
      }
      status.textContent = response.status === 401 ? "Check your email, password and account confirmation." :
        response.status === 429 ? "Too many sign-in attempts. Try again shortly." : "Sign-in is temporarily unavailable.";
    } catch {
      status.textContent = "Sign-in is temporarily unavailable.";
    } finally {
      password.value = "";
      button.disabled = false;
    }
  });
  return false;
}

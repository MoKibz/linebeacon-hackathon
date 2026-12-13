const walkthroughKey = "linebeacon.onboarding.v1";
const walkthroughs = {
  student: {
    heading: "Follow your classroom live.",
    steps: [
      ["Open your classroom", "Sign in with the account assigned to you. Your lecturer’s link takes you to the right room."],
      ["Follow the lesson", "See each slide as the lecturer advances. Click Listen live when they share their microphone."],
      ["Revisit an explanation", "Find transcribed cues in Lesson notes. Each cue points back to where it came up in the lesson."]
    ]
  },
  lecturer: {
    heading: "Bring your class into the lesson.",
    steps: [
      ["Open your teaching material", "Upload a PDF, PowerPoint, or slide images in the teaching view."],
      ["Share the classroom", "Copy the student link, then choose Share slides live. Share your microphone when students need to hear you."],
      ["Record a cue", "Select a point and click Start cue. Stop cue transcribes your explanation and posts it to the class."]
    ]
  }
};

export function offerClassroomOnboarding(page, room) {
  const panel = document.querySelector("#classroom-onboarding");
  const signIn = document.querySelector("#classroom-sign-in");
  const signInHeading = document.querySelector("#classroom-sign-in-heading");
  const signInContext = document.querySelector("#classroom-sign-in-context");
  const walkthrough = document.querySelector("#classroom-view-walkthrough");
  const intro = document.querySelector("#onboarding-intro");
  const guide = document.querySelector("#onboarding-guide");
  const guideHeading = document.querySelector("#onboarding-guide-heading");
  const guideSteps = document.querySelector("#onboarding-guide-steps");
  const back = document.querySelector("#onboarding-back");
  const roomBadge = document.querySelector(".room-indicator");
  const linkedRoom = page.searchParams.has("room");
  const urlView = page.searchParams.get("view");
  const invitationView = Object.hasOwn(walkthroughs, urlView) ? urlView : null;
  let chosenView = null;
  let currentGuide = null;
  let completed = false;

  try { completed = window.localStorage.getItem(walkthroughKey) === "done"; } catch { /* Storage is optional. */ }

  roomBadge.hidden = !linkedRoom;
  if (linkedRoom) roomBadge.querySelector("strong").textContent = room.toUpperCase();
  back.hidden = Boolean(invitationView);
  walkthrough.hidden = false;

  function showGuide(view, focus) {
    const { heading, steps } = walkthroughs[view];
    currentGuide = view;
    intro.hidden = true;
    guide.hidden = false;
    guideHeading.textContent = heading;
    guideSteps.replaceChildren(...steps.map(([label, description]) => {
      const step = document.createElement("li");
      const title = document.createElement("strong");
      title.textContent = label;
      step.append(title, description);
      return step;
    }));
    if (focus) guideHeading.focus();
  }

  function showWalkthrough(focus) {
    panel.hidden = false;
    signIn.hidden = true;
    if (invitationView) showGuide(invitationView, focus);
    else {
      intro.hidden = false;
      guide.hidden = true;
      if (focus) document.querySelector("#onboarding-heading").focus();
    }
  }

  function showSignIn(focus, view) {
    chosenView = invitationView ? null : view;
    const roomName = linkedRoom ? " for " + room.toUpperCase() : "";
    signInContext.textContent = "Use the account assigned to your classroom" + roomName + ".";
    signInContext.hidden = false;
    panel.hidden = true;
    signIn.hidden = false;
    if (focus) signInHeading.focus();
  }

  function finish(view) {
    try { window.localStorage.setItem(walkthroughKey, "done"); } catch { /* Sign-in still works. */ }
    showSignIn(true, view);
  }

  for (const choice of document.querySelectorAll("[data-onboarding-role]")) {
    choice.addEventListener("click", () => showGuide(choice.dataset.onboardingRole, true));
  }
  back.addEventListener("click", () => showWalkthrough(true));
  walkthrough.addEventListener("click", () => showWalkthrough(true));
  document.querySelector("#onboarding-skip").addEventListener("click", () => finish(null));
  document.querySelector("#onboarding-continue").addEventListener("click", () => finish(currentGuide));

  if (completed || page.searchParams.get("entry") === "signin") showSignIn(false, null);
  else showWalkthrough(false);
  return () => chosenView;
}

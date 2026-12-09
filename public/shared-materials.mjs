export function setupSharedMaterials({ roomId, isLecturer, currentSource, openSource, showToast }) {
  const panel = document.querySelector("#shared-materials");
  const list = document.querySelector("#shared-material-list");
  const share = document.querySelector("#share-source");
  const materialById = new Map();
  let publishing = false;

  function updateShare() {
    const source = currentSource();
    const published = source && materialById.has(source.id);
    share.hidden = !isLecturer || !source;
    share.disabled = publishing || Boolean(published);
    share.textContent = published ? "Source shared" : "Share source with students";
  }

  async function fetchFiles(id) {
    const material = materialById.get(id);
    if (!material) return null;
    const files = await Promise.all(material.files.map(async ({ name, url }) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error("The original source could not be opened.");
      return new File([await response.blob()], name);
    }));
    return { material, files };
  }

  function renderList() {
    panel.hidden = !materialById.size;
    list.replaceChildren();
    materialById.forEach((material) => {
      const item = document.createElement("li");
      const label = document.createElement("strong");
      label.textContent = material.name;
      const actions = document.createElement("div");
      actions.className = "source-item-actions";
      const open = document.createElement("button");
      open.type = "button";
      open.textContent = "Open source";
      open.className = "button button-quiet";
      open.addEventListener("click", () => openSource(material.id));
      actions.append(open);
      material.files.forEach((file) => {
        const link = document.createElement("a");
        link.href = file.url;
        link.download = file.name;
        link.textContent = material.files.length === 1 ? "Download" : file.name;
        link.className = "source-download";
        actions.append(link);
      });
      item.append(label, actions);
      list.append(item);
    });
  }

  async function refresh() {
    try {
      const query = new URLSearchParams({ room: roomId });
      const response = await fetch(`/api/materials?${query}`, { cache: "no-store" });
      if (!response.ok) return;
      const { materials } = await response.json();
      if (!materials.some((material) => !materialById.has(material.id))) return;
      materials.forEach((material) => materialById.set(material.id, material));
      renderList();
      updateShare();
    } catch {
      // Keep the last known classroom list available while a refresh is in flight.
    }
  }

  share.addEventListener("click", async () => {
    const source = currentSource();
    if (!isLecturer || publishing || !source || materialById.has(source.id)) return;
    publishing = true;
    updateShare();
    try {
      const form = new FormData();
      source.files.forEach((file) => form.append("files", file, file.name));
      const query = new URLSearchParams({ room: roomId, id: source.id, mode: source.mode });
      const response = await fetch(`/api/materials?${query}`, { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not share the source.");
      materialById.set(data.material.id, data.material);
      renderList();
      showToast("Original source shared with students.");
    } catch (error) {
      showToast(error.message);
    } finally {
      publishing = false;
      updateShare();
    }
  });

  return { refresh, updateShare, fetchFiles, get: (id) => materialById.get(id) };
}

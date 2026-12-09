export function presenterToken(roomId) {
  const key = `linebeacon:presenter:${roomId}`;
  const token = crypto.randomUUID();
  try {
    const stored = sessionStorage.getItem(key);
    if (stored) return stored;
    sessionStorage.setItem(key, token);
  } catch {
    // The current lecturer tab can still control the presentation for this visit.
  }
  return token;
}

export function openPresenterChannel(roomId, token) {
  if (!/^[a-f0-9-]{36}$/i.test(token || "") || typeof BroadcastChannel !== "function") return null;
  return new BroadcastChannel(`linebeacon:presenter-controls:${roomId}:${token}`);
}

export function normalizedPoint(position) {
  return position && Number.isFinite(position.x) && Number.isFinite(position.y) &&
    position.x >= 0 && position.x <= 1 && position.y >= 0 && position.y <= 1;
}

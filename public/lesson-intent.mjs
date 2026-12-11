const stopWords = new Set(("about a an and are at aloud be by can could cue did do does explain find for from go guide " +
  "had has have how i in is it lecture lecturer lesson explanation me mean mention note of on open please point read say search show " +
  "slide diagram drawing visual highlighted current speak take tell that the their them there these this to up use was were what when where which who why will " +
  "with would you").split(" "));

export function words(text) {
  return [...new Set((text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}_]{2,}/gu) || [])
    .filter((word) => !stopWords.has(word))
    .map((word) => word.length > 4 ? word.replace(/(?:s|ing|ed)$/, "") : word))];
}

export function lessonIntent(question) {
  const text = question.trim().toLowerCase().replace(/^(?:(?:hey[, ]+)?beacon[, ]+|please\s+)+/, "");
  const lines = [...new Set([...text.matchAll(/\bline\s+(\d{1,4})\b/g)].map((match) => Number(match[1])))];
  const line = lines.length === 1 ? lines[0] : null;
  const relative = !/\babout\b/.test(text) && (/\bprevious\b|go back|take me back/.test(text) ? "previous" :
    /\bnext\b/.test(text) ? "next" : /\blatest\b/.test(text) ? "latest" :
      /\b(current|this|last)\s+(cue|note|explanation)\b|\bread\s+(it|this)\b/.test(text) ? "current" : null);
  const result = (category, extra = {}) => ({ category, line, relative, ...extra });
  if (/^(?:(?:can|could|would) you )?(read|say|speak)\b|^(let me hear|play).*\b(note|cue|explanation)\b/.test(text)) {
    return result("read");
  }
  if (/^(?:(?:can|could|would) you )?(find|search|look up)\b|^where (?:in the lesson |have we )?(?:did|was|were)\b/.test(text)) {
    return result("search");
  }
  const explanation = /\b(explain|teach|why|walk me through|what does .* mean|compare)\b|^(?:what|how)\b/.test(text);
  if (!explanation && /^(go|jump|open|show|take|back|point|previous|next|current)\b|^line\s+\d+/.test(text)) {
    return result("navigate", { currentPage: /\b(?:current|this|live|shared)\s+(?:slide|page|screen)\b/.test(text) });
  }
  if (/^(?:guide me(?: through the lesson)?|walk me through (?:the|these) (?:lesson )?(?:notes|cues))[\s.!?]*$/.test(text)) {
    return result("notes");
  }
  if (!line && (/\b(diagram|drawing|figure|illustration|image|highlighted|visual)\b/.test(text) ||
      /^where (?:is|are) (?!.*\b(?:mention|note|cue)\b)/.test(text))) return result("visual");
  if (explanation || /^(?:tell me|help me understand|can you clarify)\b/.test(text)) {
    return result(/\b(guide|walk me through|step.by.step|compare)\b/.test(text) ? "guide" : "explain");
  }
  return result(words(text).length ? "search" : "unsupported");
}

export function textScore(query, text) {
  const terms = new Set(words(text));
  return query.reduce((total, word) => total + Number(terms.has(word)), 0);
}

export function rankCues(question, cues, active) {
  const query = words(question);
  if (!query.length) return [];
  return cues.map((cue, index) => {
    const { label = "", excerpt = "", sourceId, pageIndex } = cue.reference;
    const relevant = textScore(query, label + " " + excerpt + " " + cue.text + " " + (cue.notes || ""));
    const onPage = sourceId && sourceId === active?.sourceId && pageIndex === active.pageIndex;
    const score = relevant * 3 + textScore(query, label + " " + excerpt) + Number(Boolean(onPage));
    return { cue, score, relevant, index };
  }).filter(({ relevant }) => relevant > 0).sort((a, b) => b.score - a.score || b.index - a.index);
}

export function resolveCues(question, intent, cues, currentCueId, active) {
  if (intent.category === "notes") return cues.slice(-4);
  if (intent.relative) {
    let index = currentCueId ? cues.findIndex(({ id }) => id === currentCueId) : cues.length - 1;
    if (index < 0) index = cues.length - 1;
    if (intent.relative === "previous") index--;
    if (intent.relative === "next") index++;
    if (intent.relative === "latest") index = cues.length - 1;
    return cues[index] ? [cues[index]] : [];
  }
  if (intent.line !== null) {
    return cues.filter(({ reference }) =>
      Number(reference.label?.match(/\bline\s+(\d+)\b/i)?.[1]) === intent.line ||
      reference.targetId === "code-line-" + intent.line).slice(-3);
  }
  const ranked = rankCues(question, cues, active);
  return ranked.length ? ranked.filter(({ score }) => score >= ranked[0].score * 0.82)
    .slice(0, 3).map(({ cue }) => cue) : [];
}

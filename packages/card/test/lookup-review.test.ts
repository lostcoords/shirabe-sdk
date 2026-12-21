import assert from "node:assert/strict";
import test, { before } from "node:test";
import { apiHost } from "../src/word-card/api-host.js";
import type { LookupResult } from "../src/word-card/host.js";
import { fakeHost } from "./fake-host.js";
import { kimi, taberu } from "./fixtures.js";
import { installWindow, settle } from "./dom.js";

installWindow();
let card: typeof import("../src/word-card/card.js");
before(async () => { card = await import("../src/word-card/card.js"); });
const shadow = () => document.querySelector(".sb-host")!.shadowRoot!;
function button(root: ParentNode, name: string): HTMLButtonElement {
  const found = [...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === name || button.getAttribute("aria-label") === name);
  assert.ok(found, `button ${name} exists`);
  return found;
}
function word(surface = "食べました"): HTMLElement {
  const word = document.createElement("span");
  word.textContent = surface;
  word.dataset.surface = surface;
  word.dataset.lemma = "食べる";
  document.body.append(word);
  return word;
}

test("raw API lookup highlights only the parsed surface, not the scan window", async () => {
  const highlights = new Map<string, Set<Range>>();
  const oldCSS = globalThis.CSS;
  const oldHighlight = Object.getOwnPropertyDescriptor(globalThis, "Highlight");
  Object.assign(globalThis, { CSS: { highlights }, Highlight: class extends Set<Range> { constructor(...ranges: Range[]) { super(ranges); } } });
  const candidate = { id: "食べる", dictionary: "jmdict", sourceId: "1", headword: "食べる", reading: "タベル", common: true,
    pitch: [], forms: [], entries: [{ dictionary: "jmdict", type: "word", sourceId: "1",
      senses: [{ position: 0, definitions: [{ lang: "en", text: "eat" }], tags: [] }] }] };
  const host = apiHost({ apiBase: "https://fixture.invalid", fetch: async (url) => new Response(JSON.stringify(
    new URL((url instanceof Request ? url.url : String(url))).pathname.endsWith("/parse") ? { stackFingerprint: "test", results: [{ tokens: [{
      surface: "食べました", lemma: "食べる", startOffset: 0, endOffset: 5,
      kind: "inflected", inflection: { forms: [{ code: "past", label: "past" }, { code: "polite", label: "polite" }], base: "食べる" },
    }] }] } : { words: [{ candidates: [candidate] }] },
  )) });
  let origin!: HTMLElement;
  host.rememberOrigin = (word) => { origin = word; };
  try {
    card.setCardHost(host);
    card.setPopupOptions({ ...card.DEFAULT_CARD_OPTIONS, lookupDelay: 0, audioAutoplay: false });
    const source = word("昨日、食べました。次の文。");
    card.scheduleTextLookup("食べました。次の文。", source.getBoundingClientRect(), "昨日、食べました。", 3,
      { node: source.firstChild as Text, offset: 3 });
    await settle();
    assert.equal(origin.dataset.surface, "食べました");
    assert.equal(origin.dataset.lemma, "食べる");
    assert.equal(origin.dataset.targetStart, "3");
    assert.equal(origin.dataset.targetEnd, "8");
    assert.equal(shadow().querySelector(".sb-inflection")!.textContent, "past, polite");
    assert.equal([...highlights.get("sb-scan") ?? []][0]?.toString(), "食べました");
    const cached = await host.lookup("食べる", "word", { surface: "食べました" });
    assert.equal(cached.status === "found" && cached.definition?.sourceForm, undefined);
  } finally {
    card.dismissPopup();
    Object.assign(globalThis, { CSS: oldCSS });
    if (oldHighlight) Object.defineProperty(globalThis, "Highlight", oldHighlight);
    else Reflect.deleteProperty(globalThis, "Highlight");
  }
});

test("a selected shorter match carries its exact source span and senses to both save paths", async () => {
  const long = { ...taberu, headword: "東京都", entry: "jmnedict:capital", sourceForm: "東京都",
    reading: "とうきょうと", baseForm: "東京都", baseReading: "とうきょうと" };
  const short = { ...taberu, headword: "東京", entry: "jmnedict:tokyo", sourceForm: "東京",
    reading: "とうきょう", baseForm: "東京", baseReading: "とうきょう",
    senses: ["tokyo-1", "tokyo-2"].map((ref) => ({ ...taberu.senses[0]!, ref })) };
  const host = fakeHost();
  const saves: Array<{ word: HTMLElement; refs?: string[] }> = [];
  const full: Array<{ word: HTMLElement; refs?: string[]; entry?: string }> = [];
  let active: HTMLElement | null = null;
  host.onActiveLookupWord = (word) => { active = word; };
  host.lookup = async () => ({ status: "found", definition: long, alternatives: [long, short] });
  host.lookupEntry = async () => { assert.fail("selecting a complete match queried the dictionary again"); };
  host.study!.save = async (word, refs) => { saves.push({ word, refs }); return { ok: true, message: "Saved" }; };
  host.study!.renderSaveForm = async (_container, word, definition, done) => {
    full.push({ word, refs: card.picksForWord(word), entry: definition?.entry });
    done.onCancel();
  };
  card.setCardHost(host);
  card.setWriteState({ canWrite: true, connected: true });
  card.setPopupOptions({ ...card.DEFAULT_CARD_OPTIONS, lookupDelay: 0 });
  const source = word("😀東京都へ行く。");
  try {
    card.scheduleTextLookup("東京都へ行く。", source.getBoundingClientRect(), source.textContent!, 2,
      { node: source.firstChild as Text, offset: 2 }, "text", { immediate: true, contextual: true });
    await settle();
    assert.equal((active as HTMLElement | null)?.dataset.targetEnd, "5");

    button(shadow(), "Use 東京 as this word").click();
    await settle();
    const selection = active as HTMLElement | null;
    assert.ok(selection);
    assert.equal(selection.dataset.targetStart, "2");
    assert.equal(selection.dataset.targetEnd, "4");
    assert.equal(selection.dataset.surface, "東京");
    assert.equal(selection.dataset.reading, "とうきょう");
    assert.equal(selection.dataset.entry, "jmnedict:tokyo");

    const sense = shadow().querySelectorAll<HTMLInputElement>(".sb-sense-pick")[1]!;
    sense.checked = false;
    const forwarded: string[] = [];
    const onKey = (event: Event) => forwarded.push((event as KeyboardEvent).key);
    document.addEventListener("keydown", onKey);
    try {
      for (const key of [" ", "ArrowDown", "s"]) {
        sense.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, composed: true }));
      }
      assert.deepEqual(forwarded, ["s"]);
    } finally {
      document.removeEventListener("keydown", onKey);
    }
    const details = [...shadow().querySelectorAll<HTMLButtonElement>(".sb-actions button")]
      .find((control) => control.textContent?.includes("Add details"));
    assert.ok(details);
    details.click();
    await settle();
    assert.deepEqual(full, [{ word: selection, refs: ["tokyo-1"], entry: "jmnedict:tokyo" }]);

    shadow().querySelector<HTMLButtonElement>(".sb-btn-save")!.click();
    await settle();
    assert.deepEqual(saves, [{ word: selection, refs: ["tokyo-1"] }]);
    assert.equal(source.textContent, "😀東京都へ行く。");
  } finally {
    card.dismissPopup();
    assert.equal(active, null);
    card.setWriteState({ canWrite: false, connected: false });
  }
});

test("a wrapped fragment highlights the whole token across ruby without selecting the annotation", async () => {
  const highlights = new Map<string, Set<Range>>();
  const oldCSS = globalThis.CSS;
  const oldHighlight = Object.getOwnPropertyDescriptor(globalThis, "Highlight");
  Object.assign(globalThis, { CSS: { highlights }, Highlight: class extends Set<Range> { constructor(...ranges: Range[]) { super(ranges); } } });
  const line = document.createElement("p");
  line.innerHTML = "😀<span><ruby>東<rt>とう</rt></ruby></span><span>京</span>へ行く。";
  document.body.append(line);
  const fragment = line.querySelectorAll("span")[1]!;
  Object.assign(fragment.dataset, { surface: "東京", lemma: "東京", sentence: "😀東京へ行く。", targetStart: "2",
    targetEnd: "4", fragmentOffset: "1" });
  const city = { ...taberu, headword: "東京", reading: "とうきょう", sourceForm: "東京" };
  card.setCardHost(fakeHost({ study: false, definitions: { 東京: city } }));
  try {
    card.showNow(fragment);
    await settle();
    assert.deepEqual([...highlights.get("sb-scan") ?? []].map(String), ["東", "京"]);
    assert.equal(fragment.dataset.targetEnd, "4");
  } finally {
    card.dismissPopup();
    line.remove();
    Object.assign(globalThis, { CSS: oldCSS });
    if (oldHighlight) Object.defineProperty(globalThis, "Highlight", oldHighlight);
    else Reflect.deleteProperty(globalThis, "Highlight");
  }
});

test("the same scan over replaced page text refreshes its source anchor", async () => {
  const anchors: Text[] = [];
  const host = fakeHost({ study: false });
  host.lookup = async () => ({ status: "found", definition: { ...taberu, sourceForm: "食べました" } });
  host.rememberOrigin = (_word, _origin, anchor) => { if (anchor) anchors.push(anchor.node); };
  card.setCardHost(host);
  const source = word("食べました。");
  const rect = new DOMRect(10, 10, 15, 15);
  const scan = (node: Text) => card.scheduleTextLookup("食べました。", rect, "食べました。", 0,
    { node, offset: 0 }, "text", { immediate: true, contextual: true });

  try {
    const original = source.firstChild as Text;
    scan(original);
    await settle();
    const replacement = document.createTextNode(original.data);
    original.replaceWith(replacement);
    scan(replacement);
    await settle();
    assert.deepEqual(anchors, [original, replacement]);
  } finally {
    card.dismissPopup();
    source.remove();
  }
});

test("scoped study state never delays a definition or hides another selected reading", async () => {
  const money = { ...taberu, headword: "金", entry: "jmdict:money", sourceForm: "金", reading: "かね", baseReading: "かね" };
  const metal = { ...money, entry: "jmdict:metal", reading: "きん", baseReading: "きん" };
  const host = fakeHost();
  let releaseMoney!: (details: { state: "new"; decks: []; savedWholeWord: true }) => void;
  const delay = new Promise<{ state: "new"; decks: []; savedWholeWord: true }>((resolve) => { releaseMoney = resolve; });
  const asked: Array<[string | undefined, string | undefined]> = [];
  host.lookup = async () => ({ status: "found", definition: money, alternatives: [money, metal] });
  host.study!.states = async () => { assert.fail("an exact lookup read aggregate study state"); };
  host.study!.stateForWord = async (word) => {
    asked.push([word.dataset.entry, word.dataset.reading]);
    return word.dataset.entry === money.entry ? delay : { state: "none", decks: [] };
  };
  card.setCardHost(host);
  card.setWriteState({ canWrite: true, connected: true });
  const source = word("金");
  source.dataset.lemma = "金";
  try {
    card.showNow(source);
    await settle();
    assert.ok(shadow().querySelector(".sb-headword"), "visible without awaiting the study request");

    button(shadow(), "Use 金 as this word").click();
    await settle();
    releaseMoney({ state: "new", decks: [], savedWholeWord: true });
    await settle();

    assert.deepEqual(asked, [["jmdict:money", "かね"], ["jmdict:metal", "きん"]]);
    assert.ok(shadow().querySelector(".sb-btn-save"), "the other reading remains saveable");
  } finally {
    card.dismissPopup();
    source.remove();
    card.setWriteState({ canWrite: false, connected: false });
  }
});

test("retry uses the original marked caption snapshot until the reader looks it up again", async () => {
  const host = fakeHost({ study: false });
  let failed = true;
  host.lookup = async () => failed ? { status: "failed", message: "Unavailable" } : { status: "found", definition: taberu };
  const timestamps: Array<string | undefined> = [];
  host.rememberOrigin = (_word, origin) => {
    timestamps.push(origin?.closest<HTMLElement>("[data-media-timestamp]")?.dataset.mediaTimestamp);
  };
  card.setCardHost(host);
  const target = word("食べました");
  target.dataset.sentence = "食べました";
  target.dataset.mediaTimestamp = "1000";
  try {
    card.showNow(target);
    await settle();
    target.dataset.mediaTimestamp = "4000";
    failed = false;
    button(shadow(), "Retry lookup").click();
    await settle();
    assert.deepEqual(timestamps, ["1000"]);

    card.showNow(target);
    await settle();
    assert.deepEqual(timestamps, ["1000", "4000"], "a fresh lookup can capture the new cue");
  } finally {
    card.dismissPopup();
    target.remove();
  }
});

test("a scoped popup with no online state leaves its marked word's coverage alone", async () => {
  const host = fakeHost({ definitions: { 食べる: taberu } });
  host.study!.stateForWord = async () => null;
  let active: HTMLElement | null = null;
  host.onActiveLookupWord = (word) => { active = word; };
  card.setCardHost(host);
  card.setWriteState({ canWrite: true, connected: true });
  const source = word("食べる");
  source.dataset.sentence = "食べる";
  source.dataset.targetStart = "0";
  source.dataset.targetEnd = "3";
  source.dataset.state = "learning";
  source.dataset.cardId = "7";
  try {
    card.showNow(source);
    await settle();
    const action = active as HTMLElement | null;
    assert.ok(action);
    assert.notEqual(action, source);
    assert.equal(action.dataset.cardId, undefined);
    assert.equal(source.dataset.cardId, "7");
    assert.equal(source.dataset.state, "learning");
    assert.ok(source.classList.contains("sb-word-open"));
    assert.ok(shadow().querySelector(".sb-btn-save"));
  } finally {
    card.dismissPopup();
    source.remove();
    card.setWriteState({ canWrite: false, connected: false });
  }
});

test("wrapped inflection belongs to its original entry, survives return, and never mutates a cached definition", async () => {
  const definition = { ...taberu, sourceForm: undefined, inflection: undefined, inflectionBase: undefined };
  const original = structuredClone(definition);
  const host = fakeHost({ study: false, definitions: { 食べる: definition, 君: kimi } });
  host.candidatesFor = () => [definition, kimi].map((def) => ({ entry: def.entry!, headword: def.headword, reading: def.reading, common: true }));
  card.setCardHost(host);
  const target = word();
  target.dataset.entry = definition.entry;
  target.dataset.inflection = '["past","polite"]';
  target.dataset.inflectionBase = "食べる";
  card.showNow(target);
  await settle();
  assert.equal(shadow().querySelector(".sb-inflection")?.textContent, "past, polite");
  (shadow().querySelectorAll<HTMLButtonElement>(".sb-candidate")[1]).click();
  await settle();
  assert.equal(shadow().querySelector(".sb-inflection"), null);
  card.dismissPopup();
  card.showNow(target);
  await settle();
  assert.equal(shadow().querySelector(".sb-inflection"), null, "reopening an alternate identity cannot acquire the original explanation");
  (shadow().querySelectorAll<HTMLButtonElement>(".sb-candidate")[0]).click();
  await settle();
  assert.equal(shadow().querySelector(".sb-inflection")?.textContent, "past, polite");
  assert.deepEqual(definition, original);
  card.dismissPopup();
});

test("choosing a candidate after a raw scan keeps the matched surface for pinned lookup", async () => {
  const host = fakeHost({ study: false });
  const requests: string[][] = [];
  host.lookup = async () => ({ status: "found", definition: { ...taberu, sourceForm: "食べました" },
    candidates: [taberu, kimi].map((def) => ({ entry: def.entry!, headword: def.headword, reading: def.reading, common: true })) });
  host.lookupEntry = async (entry, surface) => { requests.push([entry, surface]); return { status: "found", definition: kimi }; };
  card.setCardHost(host);
  card.scheduleTextLookup("食べました。次の文。", new DOMRect(0, 0, 10, 10), "昨日、食べました。", 3);
  await settle();
  shadow().querySelectorAll<HTMLButtonElement>(".sb-candidate")[1].click();
  await settle();
  assert.deepEqual(requests, [[kimi.entry, "食べました"]]);
  card.dismissPopup();
});

test("a wrapped lexical adverb explains its adjective base without changing note identity", async () => {
  const definition = { ...kimi, headword: "確かに", reading: "たしかに", entry: "jmdict:1205770" };
  const host = fakeHost({ study: false, definitions: { 確かに: definition } });
  card.setCardHost(host);
  const target = word("確かに");
  target.dataset.lemma = "確かに";
  target.dataset.entry = definition.entry;
  target.dataset.inflection = '["adverbial"]';
  target.dataset.inflectionBase = "確か";
  card.showNow(target);
  await settle();
  assert.equal(shadow().querySelector(".sb-inflection")?.textContent, "adverbial");
  assert.equal(target.dataset.lemma, "確かに");
  assert.equal(target.dataset.entry, definition.entry);
  card.dismissPopup();
});

test("malformed or oversized wrapped explanations cannot break lookup or override the resolved entry", async () => {
  for (const inflection of ["{", '[42]', '"past"', JSON.stringify(Array(33).fill("past"))]) {
    const host = fakeHost({ study: false, definitions: { 食べる: { ...taberu, inflection: undefined, sourceForm: undefined } } });
    card.setCardHost(host);
    const target = word();
    target.dataset.entry = taberu.entry;
    target.dataset.inflection = inflection;
    target.dataset.inflectionBase = "食べる";
    card.showNow(target);
    await settle();
    assert.ok(shadow().querySelector(".sb-headword"));
    assert.equal(shadow().querySelector(".sb-inflection"), null);
    card.dismissPopup();
  }
});

test("Retry repeats the exact pinned lookup once, keeps history and focus, and recovers in place", async () => {
  const requests: string[][] = [];
  let finish!: (result: LookupResult) => void;
  const host = fakeHost({ study: false });
  host.lookupEntry = async (entry, surface) => {
    requests.push([entry, surface]);
    if (requests.length === 1) return { status: "failed", message: "Connection lost. Try again." };
    return new Promise((resolve) => { finish = resolve; });
  };
  card.setCardHost(host);
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  const target = word();
  target.dataset.entry = taberu.entry;
  card.showNow(target);
  await settle();
  assert.equal(shadow().querySelector('[role="status"]')?.textContent, "Connection lost. Try again.");
  const retry = button(shadow(), "Retry lookup");
  retry.focus();
  retry.click();
  retry.click();
  await settle();
  assert.deepEqual(requests, [[taberu.entry, "食べました"], [taberu.entry, "食べました"]]);
  assert.equal(button(shadow(), "Previous lookup").disabled, true);
  assert.equal(shadow().activeElement, shadow().querySelector('[role="dialog"]'));
  finish({ status: "found", definition: taberu });
  await settle();
  assert.equal(shadow().querySelector(".sb-popup-message"), null);
  assert.ok(shadow().querySelector(".sb-headword"));
  card.dismissPopup();
  assert.equal(document.activeElement, opener);
});

test("a late Retry result cannot replace a newer word or reopen a dismissed popup", async () => {
  for (const dismiss of [false, true]) {
    let calls = 0;
    let finish!: (result: LookupResult) => void;
    const host = fakeHost({ study: false });
    host.lookup = async (query) => {
      if (query === "君") return { status: "found", definition: kimi };
      if (++calls === 1) return { status: "failed", message: "Offline" };
      return new Promise((resolve) => { finish = resolve; });
    };
    card.setCardHost(host);
    card.showNow(word());
    await settle();
    button(shadow(), "Retry lookup").click();
    await settle();
    if (dismiss) card.dismissPopup();
    else {
      const next = word("君");
      next.dataset.lemma = "君";
      card.showNow(next);
      await settle();
    }
    finish({ status: "found", definition: taberu });
    await settle();
    if (dismiss) assert.equal(shadow().querySelector(".sb-visible"), null);
    else assert.match(shadow().querySelector(".sb-headword")!.textContent!, /君/);
    card.dismissPopup();
  }
});

test("a rejected host lookup shows a safe, recoverable error instead of an unhandled rejection", async () => {
  const host = fakeHost({ study: false });
  let attempts = 0;
  host.lookup = async () => {
    if (++attempts === 1) throw new Error("Connection interrupted.");
    return { status: "found", definition: taberu };
  };
  card.setCardHost(host);
  card.showNow(word());
  await settle();
  assert.equal(shadow().querySelector('[role="status"]')?.textContent, "Definitions are unavailable. Please try again later.");
  button(shadow(), "Retry lookup").click();
  await settle();
  assert.ok(shadow().querySelector(".sb-headword"));
  card.dismissPopup();
});

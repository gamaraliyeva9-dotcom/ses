"use strict";
const server = document.querySelector("meta[name=server]")?.content || "";  // empty: the page's own server
const $ = (id) => document.getElementById(id);
const LONGEST = { read: 38, free: 70 };  // seconds; the server takes 40 and 75
const PIECE = 524288;  // bytes in one request, so that a proxy that cuts it after a minute lets a slow line through
const KEEP = 72 * 3600000;  // a weekend without internet
const REST = 5 * 60;  // seconds of a break between reading and free talk
const PROBLEMS = {
  no_name: "Adınızı və soyadınızı hərflərlə yazın.", no_age: "Yaşınızı rəqəmlə yazın.",
  under_age: "Yalnız 18 yaşı tamam olanlar yaza bilər.",
  not_on_list: "Bu məlumatla davam etmək alınmadı. Yazılışı yoxlayın. Yenə alınmasa və ya başqa cihazda başlamısınızsa, linki göndərən adama yazın.",
  full: "Bütün yerlər tutulub. Linki göndərən adama yazın.",
  slow_down: "Çox cəhd edildi. 10 dəqiqə sonra yenidən yoxlayın.",
  bad_link: "Yazmaq artıq mümkün deyil. Linki göndərən adama yazın.", not_agreed: "Yazmaq artıq mümkün deyil. Linki göndərən adama yazın.",
  not_wav: "Yazı alınmadı. Yenidən oxuyun.", wrong_format: "Mikrofonun formatı uyğun deyil. Başqa mikrofon seçin.",
  wrong_length: "Yazı çox qısa və ya çox uzundur. Yenidən oxuyun.",
  too_loud: "Səs çox gurdur. Bir az uzaqlaşıb yenidən oxuyun.", too_quiet: "Səs çox zəifdir. Yaxınlaşıb yenidən oxuyun.",
  noisy: "Otaq səs-küylüdür. Yaxından və ya sakit yerdə yenidən oxuyun.",
  cut: "Əvvəli və ya sonu kəsilib. Düyməni basandan sonra yarım saniyə gözləyin.",
  wrong_words: "Cümlə yarımçıq alınıb. Yenidən oxuyun.", not_speech: "Danışıq eşidilmədi. Yenidən oxuyun.",
  person_full: "Sizin üçün ayrılan yer dolub. Yazdıqlarınız saxlanılıb. Linki göndərən adama yazın.",
  campaign_full: "Serverdə yazılar üçün ayrılan yer dolub. Yazdıqlarınız saxlanılıb. Linki göndərən adama yazın.",
  unknown_sentence: "Bu yazı artıq lazım deyil. Ekrandakı ilə davam edin.",
  too_many: "Bu cümlə çox yazılıb.", storage: "Serverdə yer qalmayıb. Linki göndərən adama yazın.",
  offline: "İnternet yoxdur. Yazı itməyib, internet gələndə özü göndəriləcək.",
  busy: "Server məşğuldur. Yazı itməyib, bir azdan özü göndəriləcək.",
  slow_line: "İnternet çox yavaşdır. Yazı itməyib, özü yenidən göndəriləcək. Wi-Fi varsa, qoşulun.",
};
const why = (state) => PROBLEMS[state.problem] || "Alınmadı. Bir az sonra yenidən cəhd edin.";
let secret = "", sentences = [], done = new Set(), place = 0, sound = null, chunks = null, busy = false, timer = 0;
let waiting = null;  // a take the server has not answered for: {id, data, row}, and while it is sent {hash, missing}
let last = null;     // the take that was kept last: {row, data}
let redo = false;     // the kept sentence is on the screen again
let refused = 0;     // in a row, of this sentence
let whole = { done: 0, of: 0 };  // the campaign; "sentences" is only today's portion
let dayEnds = 0;     // by this device's clock, which may be wrong: only the distance to it comes from the server
let rest = 0;        // the end of the break that is on the screen
let rested = "";     // the row before which a break was offered: once is enough
let began = 0;       // the start of the recording
const AGAIN = new Set(["not_wav", "wrong_format", "wrong_length", "too_loud", "too_quiet", "noisy", "cut", "wrong_words", "not_speech", "too_many", "unknown_sentence"]);
const LATER = new Set(["offline", "busy", "slow_line"]);  // nothing is wrong with the take: the page sends it again by itself
let resend = 0, tried = 0;
let awake = null, seedHere = "";

const store = (open) => ({  // a private window may refuse it
  get(key) { try { return open().getItem(key) || ""; } catch { return ""; } },
  set(key, value) { try { if (value) open().setItem(key, value); else open().removeItem(key); } catch { /* see above */ } },
});
const tab = store(() => sessionStorage), device = store(() => localStorage);
/** The one take that the server has not answered for, so that a dead tab does not lose it. The key does not tell whose it is. */
const box = {
  /** The spare copy must never hold up the recording: some browsers do not answer here at all. */
  run(mode, job) { return Promise.race([this.work(mode, job), new Promise((go) => setTimeout(go, 1500))]); },
  async work(mode, job) {
    try {
      const base = await new Promise((yes, no) => {
        const open = indexedDB.open("donor", 1);
        open.onupgradeneeded = () => open.result.createObjectStore("take");
        open.onsuccess = () => yes(open.result);
        open.onerror = () => no(open.error);
      });
      return await new Promise((yes, no) => {
        const change = base.transaction("take", mode), asked = job(change.objectStore("take"));
        change.oncomplete = () => { base.close(); yes(asked.result); };
        change.onerror = change.onabort = () => { base.close(); no(change.error); };
      });
    } catch { return undefined; }  // a private window may refuse it; then the take is only in this tab
  },
  async key() {
    return letters(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`take|${secret}`))));
  },
  async put(take) { const key = await this.key(); await this.run("readwrite", (all) => all.put({ ...take, time: Date.now() }, key)); },
  async get() { const key = await this.key(); return this.run("readonly", (all) => all.get(key)); },
  /** A voice does not stay on a phone for longer than three days, whoever it belongs to. */
  async tidy() {
    await this.run("readwrite", (all) => {
      const each = all.openCursor();
      each.onsuccess = () => {
        if (!each.result) return;
        if (!(each.result.value.time > Date.now() - KEEP)) each.result.delete();
        each.result.continue();
      };
      return each;
    });
  },
  async clear() { const key = await this.key(); await this.run("readwrite", (all) => all.delete(key)); },
};
const letters = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_");

/** The secret of one person on this device. It comes from a random number that never leaves the device and the name,
 *  so the same person gets the same one again, the next person on a shared device another, and no name is stored. */
/** The code of the readers' common link. It is after "#", which a browser sends to nobody; the device keeps it for the bare address. */
function code() {
  const here = location.hash.slice(1);
  if (here) device.set("code", here);
  return here || device.get("code");
}

async function secretOf(name, surname) {
  let seed = device.get("seed") || tab.get("seed") || seedHere;
  if (!seed) seed = letters(crypto.getRandomValues(new Uint8Array(24)));
  device.set("seed", seed);
  tab.set("seed", seed);
  seedHere = seed;
  const plain = `${name} ${surname}`.normalize("NFC").replace(/İ/g, "i").replace(/I/g, "ı").toLowerCase()
    .replace(/[əıöüğşç]/g, (x) => "eiougsc"["əıöüğşç".indexOf(x)]).normalize("NFD").replace(/[^\p{L}\s'’.-]/gu, "")
    .split(/[\s'’.-]+/).filter(Boolean).sort().join(" ");
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${seed}|${plain}`));
  return letters(new Uint8Array(hash).slice(0, 24));
}

async function ask(path, body, tries = 1, more = {}) {
  for (let left = tries; ; left--) {
    const stop = new AbortController(), late = setTimeout(() => stop.abort(), 70000);
    try {
      const answer = await fetch(server + path, { method: body === undefined ? "GET" : "POST", body, headers: secret ? { "X-Invite": secret, ...more } : more, signal: stop.signal });
      const state = await answer.json();
      if (answer.ok || state.problem) return state;
      throw new Error();
    } catch {
      if (left <= 1) return { problem: "offline" };
      await new Promise((go) => setTimeout(go, 1500));
    } finally {
      clearTimeout(late);
    }
  }
}

function only(id) { for (const part of ["wait", "start", "studio"]) $(part).hidden = part !== id; }
const free = (row) => row?.group === "free";  // a question to talk about, not a sentence to read
const here = () => waiting?.row || sentences[place];
const where = (row) => sentences.findIndex((one) => one.id === row?.id);
const ready = () => sentences.every((row) => done.has(row.id));
const minutes = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
function note(text, kind) {
  $("note").textContent = free(here()) ? text.replace(/enidən oxuyun/g, "enidən danışın") : text;
  $("note").className = kind || "";
}
const how = () => (ready() && !waiting ? "" : free(here()) ? "Düyməni basın və cavab verin. 30–60 saniyə danışın." : "Düyməni basın və cümləni oxuyun.");

function draw() {
  const made = sentences.filter((row) => done.has(row.id)).length, part = sentences.length > 0 && sentences.length !== whole.of;
  $("count").textContent = part ? `Bu gün: ${made} / ${sentences.length}` : `${whole.done} / ${whole.of}`;
  $("whole").textContent = part ? `Ümumi: ${whole.done} / ${whole.of}` : "";
  $("bar").max = part ? sentences.length : whole.of || 1;
  $("bar").value = part ? made : whole.done;
  const finished = ready() && !redo && !waiting;
  const text = rest ? "Fasilə. Su için, bir az gəzin." : !finished ? here().text
    : whole.done >= whole.of ? "Bütün cümlələr hazırdır. Çox sağ olun!" : "Bu günün payı hazırdır. Çox sağ olun! Sabah davam edərik.";
  if ($("sentence").textContent !== text) $("sentence").textContent = text;  // a screen reader says it once
  $("kind").textContent = rest || finished ? "" : free(here()) ? "Sual. Öz sözlərinizlə cavab verin." : "Cümlə. Olduğu kimi oxuyun.";
  $("record").textContent = rest ? "Davam et" : chunks ? "Dayandır" : busy ? "Saxlanır" : waiting ? "Göndər" : "Yaz";
  $("record").classList.toggle("on", Boolean(chunks));
  $("record").disabled = (busy && !chunks) || finished;
  const heard = waiting || last;
  $("listen").hidden = Boolean(rest) || !heard || Boolean(heard.restored);  // a name opens the page, so it must not play an old voice
  $("again").hidden = Boolean(rest) || (!waiting && where(last?.row) < 0 && !redo && refused < 2);
  $("again").textContent = waiting ? "Yenidən" : redo ? "Növbəti" : refused >= 2 ? "Keç" : "Yenidən";
  $("listen").disabled = $("again").disabled = $("leave").disabled = busy || Boolean(chunks);
  tick();
}

/** The time of an answer that is being recorded, or what is left of the break. */
function tick() {
  const left = Math.max(0, Math.ceil((rest - Date.now()) / 1000));
  if (rest && !left && $("clock").textContent !== minutes(0)) note("Fasilə bitdi. Hazır olanda davam edin.");
  $("clock").textContent = rest ? minutes(left) : chunks && free(here()) ? minutes((Date.now() - began) / 1000) : "";
}

function nextOpen(from) {
  for (let step = 0; step < sentences.length; step++) {
    const at = (from + step) % sentences.length;
    if (!done.has(sentences[at].id)) return at;
  }
  return Math.max(0, Math.min(from, sentences.length - 1));
}

/** Today's rows and the progress, as every answer of the server gives them. True when the rows are others than before. */
function accept(state) {
  const at = sentences[place], before = sentences.map((row) => row.id).join();
  sentences = state.sentences;
  done = new Set(state.done);
  whole = state.campaign;
  dayEnds = Date.now() + state.left * 1000;
  place = nextOpen(Math.max(0, where(at)));
  return before !== sentences.map((row) => row.id).join();
}

/** The day has changed while the page was open. It waits for an unsent take: the answer to that brings the new rows. */
let renewing = false;
async function renew() {
  const idle = () => !busy && !chunks && !waiting && !redo && !$("studio").hidden && Date.now() >= dayEnds;
  if (renewing || !idle()) return;
  renewing = true;
  const state = await ask("/state");
  renewing = false;
  if (state.problem || !state.agreed || !idle() || !accept(state)) return;
  rest = refused = place = 0;
  last = null;
  place = nextOpen(0);
  draw();
  note(ready() ? "" : `Yeni gün başladı. ${how()}`);
}

function pause() {
  closeMicrophone("");  // nobody is heard during a break
  awake?.release();
  awake = null;
  rest = Date.now() + REST * 1000;
}

async function open(state) {
  accept(state);
  place = nextOpen(0);
  $("who").textContent = state.name;  // on a shared phone everybody sees whose recordings these are
  const kept = await box.get();
  if (kept) {  // perhaps from yesterday, so its row is not one of today's; or a second recording of a kept sentence
    waiting = { id: kept.id, data: kept.data, row: kept.row, restored: true };
    place = nextOpen(Math.max(0, where(kept.row)));
  }
  only("studio");
  draw();
  if (waiting) note("Sonuncu yazı göndərilməyib. \"Göndər\" düyməsini basın.", "bad");
  else note(done.size && !ready() ? "Qaldığınız yerdən davam edirsiniz." : how());
  $("record").focus({ preventScroll: true });
}

const canRecord = () => Boolean(navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode);
const OTHER_BROWSER = "Bu brauzer səs yaza bilmir. Linki Chrome və ya Safari-də açın.";

/** After a call, a lock or a headset the old microphone may give silence for ever: the next take opens a new one. */
function closeMicrophone(text) {
  const old = sound;
  sound = null;
  drop(text);
  if (!old) return;
  old.stream.getTracks().forEach((track) => { track.onended = track.onmute = null; track.stop(); });
  old.onstatechange = null;
  if (old.state !== "closed") old.close();
}

const inTime = (promise) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new DOMException("", "TimeoutError")), 4000))]);

async function microphone() {
  if (sound) return;
  if (!canRecord()) throw new DOMException("", "NotSupportedError");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  let context, source;
  try {
    context = new AudioContext({ sampleRate: 48000 });
    source = context.createMediaStreamSource(stream);
  } catch {  // some browsers take a microphone only at its own rate
    context = new AudioContext();
    source = context.createMediaStreamSource(stream);
  }
  try {
    await context.audioWorklet.addModule("worklet.js?v=50ebac8b1258");
  } catch {  // the page was opened, then the internet went: a reload now would lose the page
    stream.getTracks().forEach((track) => track.stop());
    context.close();
    throw new DOMException("", "NetworkError");
  }
  const tap = new AudioWorkletNode(context, "tap", { channelCount: 1, channelCountMode: "explicit" });
  let height = 0;
  tap.port.onmessage = ({ data }) => {
    if (chunks) chunks.push(data);
    height = data.reduce((top, x) => Math.max(top, Math.abs(x)), height * 0.95);
    $("record").style.setProperty("--level", chunks ? Math.min(1, height * 1.5).toFixed(2) : 0);
  };
  source.connect(tap);
  context.stream = stream;
  sound = context;
  const track = stream.getAudioTracks()[0];
  track.onended = track.onmute = () => closeMicrophone("Mikrofon ayrıldı. Yenidən oxuyun.");
}

function drop(text) {  // a take that was cut off is not a take
  if (!chunks) return;
  clearTimeout(timer);
  chunks = null;
  busy = false;
  draw();
  note(text, "bad");
}

function wav(parts, rate) {
  const size = parts.reduce((sum, part) => sum + part.length, 0);
  const view = new DataView(new ArrayBuffer(44 + 2 * size));
  const word = (at, text) => [...text].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)));
  word(0, "RIFF"); view.setUint32(4, 36 + 2 * size, true); word(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, 2 * rate, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); word(36, "data"); view.setUint32(40, 2 * size, true);
  let at = 44;
  for (const part of parts) for (const x of part) {
    view.setInt16(at, Math.round(Math.max(-1, Math.min(1, x)) * 32767), true);
    at += 2;
  }
  return view.buffer;
}

/** The take in pieces. The server says which ones it does not have yet, so a line that broke costs one piece. */
async function pieces(take) {
  if (!take.hash) {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", take.data));
    take.hash = [...hash].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    take.missing = [0];
  }
  const size = take.data.byteLength, count = Math.ceil(size / PIECE);
  for (let turn = 0; turn < 4 * count + 8; turn++) {
    const at = take.missing[0] ?? 0;  // nothing is missing, and still no answer about the take: an empty body asks for it
    const result = await ask(`/clip/${take.id}`, take.missing.length ? take.data.slice(at * PIECE, (at + 1) * PIECE) : "", 3,
      { "X-Take": `${take.hash}.${size}.${at * PIECE}` });
    if (result.problem || !result.missing) return result;
    take.missing = result.missing;
    if (count > 1) note(`Göndərilir: ${Math.round(100 * (count - take.missing.length) / count)}%`);
  }
  return { problem: "offline" };
}

async function send() {
  clearTimeout(resend);
  busy = true;
  draw();
  note("Saxlanır...");
  await box.put({ id: waiting.id, data: waiting.data, row: waiting.row });
  const result = await pieces(waiting);  // the same take twice is kept once
  busy = false;
  if (result.problem && !AGAIN.has(result.problem)) {
    draw();  // the take stays here until the server has it
    note(why(result), "bad");
    if (LATER.has(result.problem)) {  // not everybody at the same moment, and less often when it goes on
      const wait = Math.min(60, 5 * 2 ** tried++) * (1 + Math.random());
      resend = setTimeout(() => { if (waiting && !busy && !chunks) send(); }, wait * 1000);
    }
    return;
  }
  tried = 0;
  const { data, row, restored } = waiting;
  waiting = null;
  await box.clear();
  if (result.problem) {
    refused += 1;
    last = null;
    draw();
    note(result.problem === "wrong_length" && free(row) ? "Cavab çox qısadır. 30–60 saniyə danışın." : why(result), "bad");
    return;
  }
  refused = 0;
  redo = false;
  last = { row, data, restored };
  const changed = accept(result), next = sentences[place];
  if (ready()) closeMicrophone("");
  else if (!changed && free(next) !== free(row) && rested !== next.id) {
    rested = next.id;
    pause();
  }
  draw();
  note(rest ? `Saxlandı. 5 dəqiqə dincəlin, sonra ${free(next) ? "söhbət" : "cümlələr"} başlayır. Gözləmək istəmirsinizsə, davam edin.`
    : ready() ? "Saxlandı." : result.marked ? `Saxlandı, sonra dinlənəcək. ${free(next) ? "Növbəti cavabda bir az aydın danışın." : "Növbəti cümləni bir az aydın oxuyun."}`
      : `Saxlandı. ${free(next) ? "Növbəti suala cavab verin." : "Növbəti cümləni oxuyun."}`, "good");
}

async function record() {
  if (busy) return;
  if (waiting) { await send(); return; }
  if (rest) { rest = 0; draw(); note(how()); return; }
  if (chunks) {
    clearTimeout(timer);
    waiting = { id: sentences[place].id, row: sentences[place], data: wav(chunks, sound.sampleRate) };
    chunks = null;
    await send();
    return;
  }
  busy = true;
  draw();
  try {
    await microphone();
    await inTime(sound.resume());
    if (sound.state !== "running") throw new DOMException("", "TimeoutError");
    sound.onstatechange = () => { if (sound?.state !== "running") closeMicrophone("Yazı yarımçıq qaldı. Yenidən oxuyun."); };
    navigator.wakeLock?.request("screen").then((lock) => { awake?.release(); awake = lock; }).catch(() => {});
    chunks = [];
    began = Date.now();
    timer = setTimeout(record, LONGEST[free(here()) ? "free" : "read"] * 1000);
    note(free(here()) ? "Danışın. 30–60 saniyə kifayətdir. Ad və ünvan deməyin." : "Oxuyun.");
  } catch (error) {
    closeMicrophone("");  // the next press opens a new one
    note({ TimeoutError: "Mikrofon cavab vermədi. Yenidən basın.", NotAllowedError: "Brauzerdə mikrofona icazə verin.", NotFoundError: "Mikrofon tapılmadı.",
      NetworkError: "İnternet yoxdur. Səhifəni bağlamayın, bir az sonra yenidən basın.",
      NotSupportedError: OTHER_BROWSER }[error.name] || "Mikrofon açılmadı. Səhifəni yeniləyin.", "bad");
  } finally {
    busy = false;
    draw();
  }
}

$("record").onclick = record;
$("again").onclick = () => {
  if (busy || chunks) return;
  if (waiting) {  // once more instead of sending it; a minute of talk is not said again as easily as a sentence
    if (free(waiting.row) && !confirm("Bu cavab hələ göndərilməyib. Silinsin?")) return;
    waiting = null;
    clearTimeout(resend);
    box.clear();
  }
  else if (redo) { redo = false; refused = 0; last = null; place = nextOpen(place); }
  else if (refused >= 2) { refused = 0; place = nextOpen(place + 1); }
  else if (last) { redo = true; place = where(last.row); }
  draw();
  note($("record").disabled ? "" : how() || "Düyməni basın və yenidən oxuyun.");
  $("record").focus({ preventScroll: true });
};
$("listen").onclick = async () => {
  const take = waiting || last;
  if (busy || chunks || !take || take.restored) return;
  const address = URL.createObjectURL(new Blob([take.data], { type: "audio/wav" }));
  const player = new Audio(address);
  player.onended = () => URL.revokeObjectURL(address);
  await player.play().catch(() => note("Yazını dinləmək alınmadı.", "bad"));
  $("record").focus({ preventScroll: true });  // so that Space records again
};

$("start").onsubmit = async (event) => {
  event.preventDefault();
  if (busy) return;
  const name = $("name").value.trim(), surname = $("surname").value.trim(), age = $("age").value.trim();
  const word = (text) => /^\p{L}[\p{L}\s'’.-]+$/u.test(text);
  const wrong = !word(name) ? ["name", "no_name"] : !word(surname) ? ["surname", "no_name"]
    : !/^\d{1,3}$/.test(age) || Number(age) < 1 || Number(age) > 100 ? ["age", "no_age"] : Number(age) < 18 ? ["age", "under_age"] : null;
  for (const id of ["name", "surname", "age"]) $(id).setAttribute("aria-invalid", String(wrong?.[0] === id));
  $("problem").textContent = wrong ? PROBLEMS[wrong[1]] : "";
  if (wrong) { $(wrong[0]).focus(); return; }
  if (!canRecord()) { $("problem").textContent = OTHER_BROWSER; return; }  // before the start ties the person to this browser
  busy = true;
  $("go").disabled = true;
  try {
    secret = await secretOf(name, surname);
    const state = await ask("/start", JSON.stringify({ name, surname, age: Number(age), code: code() }), 3);
    busy = false;
    if (state.problem) {
      secret = "";
      $("problem").textContent = state.problem === "offline" ? "İnternet yoxdur. Yenidən cəhd edin." : why(state);
      return;
    }
    tab.set("person", secret);
    $("start").reset();
    await open(state);
  } finally {
    busy = false;
    $("go").disabled = false;
  }
};

async function leave() {
  await box.clear();
  tab.set("person", "");
  waiting = null;
  location.reload();
}
$("leave").onclick = () => {
  if (busy || chunks || (waiting && !confirm("Sonuncu yazı göndərilməyib. Yenə də çıxırsınız?"))) return;
  leave();
};
$("withdraw").onclick = async () => {
  if (busy || chunks || !confirm("Razılığınız geri götürülsün? Bundan sonra yazı qəbul edilməyəcək.")) return;
  const state = await ask("/withdraw", "", 3);
  if (state.problem === "bad_link") {  // perhaps the person goes on with another phone: this one can close nothing
    note("Bu telefondan razılığı geri götürmək alınmadı. Linki göndərən adama yazın.", "bad");
    return;
  }
  if (state.problem) { note(`Razılıq geri götürülmədi. ${why(state)}`, "bad"); return; }
  leave();
};

document.onkeydown = (event) => {
  if (event.code !== "Space" || event.repeat || $("studio").hidden || event.target.closest?.("button, summary, input")) return;
  event.preventDefault();
  record();
};
document.onvisibilitychange = () => { if (document.hidden) closeMicrophone("Yazı yarımçıq qaldı. Yenidən oxuyun."); else renew(); };
setInterval(tick, 500);
setInterval(renew, 30000);
window.onbeforeunload = (event) => { if (waiting) event.preventDefault(); };

(async () => {  // the same tab goes on by itself; a closed one asks for the name again, because the device may be shared
  box.tidy();  // nobody waits for it: the form is already on the screen
  secret = tab.get("person");
  if (!secret) return;
  only("wait");
  const state = await ask("/state", undefined, 2);
  if (!state.problem && state.agreed) { await open(state); return; }
  if (state.problem !== "offline") tab.set("person", "");
  secret = "";
  only("start");
  $("problem").textContent = state.problem === "offline" ? "İnternet yoxdur. Yenidən cəhd edin." : "";
})();

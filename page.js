"use strict";
const server = document.querySelector("meta[name=server]")?.content || "";  // empty: the page's own server
const $ = (id) => document.getElementById(id);
const FIRST = 10;  // the sentences that everybody reads
const PROBLEMS = {
  not_wav: "Yazı alınmadı. Yenidən yazın.", wrong_format: "Mikrofonun formatı uyğun deyil. Başqa mikrofon seçin.",
  wrong_length: "Yazı çox qısa və ya çox uzundur. Yenidən yazın.",
  too_loud: "Səs çox gurdur. Mikrofondan bir az uzaqlaşın.", too_quiet: "Səs çox zəifdir. Mikrofona yaxınlaşın.",
  noisy: "Otaq səs-küylüdür. Küyü azaldın və ya mikrofona yaxınlaşın.",
  cut: "Cümlənin əvvəli və ya sonu kəsilib. Düymədən sonra yarım saniyə susun.",
  wrong_words: "Cümlə yarımçıq və ya çox yavaş oxunub. Yenidən yazın.",
  not_agreed: "Razılıq yoxdur, yazı saxlanmadı.", text_changed: "Razılıq mətni dəyişib. Səhifəni yeniləyin.",
  no_name: "Adınızı və soyadınızı hərflərlə yazın.", no_gender: "Cinsinizi seçin.", no_age: "Yaşınızı rəqəmlə yazın.",
  under_age: "Yalnız 18 yaşı tamam olanlar yaza bilər.", full: "Bu link üzrə yerlər dolub. Linki göndərən adama yazın.",
  too_many: "Bu cümlə çox yazılıb. Növbətiyə keçin.",
  bad_link: "Link düzgün deyil və ya vaxtı bitib. Linki sizə göndərən adama yazın.",
  storage: "Serverdə yer qalmayıb, yazı saxlanmadı. Linki göndərən adama yazın.",
  offline: "Serverlə əlaqə yoxdur. İnterneti yoxlayıb yenidən cəhd edin.",
};
const why = (state) => PROBLEMS[state.problem] || "Alınmadı. Bir az sonra yenidən cəhd edin.";
let secret = "", joining = false, sentences = [], done = new Set(), place = 0, textHash = "", sound = null, chunks = null, busy = false;

const memory = {  // a private window may refuse it; then only the personal link brings the person back
  get(key) { try { return localStorage.getItem(key) || ""; } catch { return ""; } },
  set(key, value) { try { if (value) localStorage.setItem(key, value); else localStorage.removeItem(key); } catch { /* see above */ } },
};

function note(text, kind) { $("note").textContent = text; $("note").className = kind || ""; }
function only(id) { for (const part of ["closed", "known", "agreement", "studio"]) $(part).hidden = part !== id; }
function closed(text) { $("closednote").textContent = text; only("closed"); }

async function ask(path, body, tries = 1) {
  for (let left = tries; ; left--) {
    try {
      const answer = await fetch(server + path, { method: body === undefined ? "GET" : "POST", body, headers: secret ? { "X-Invite": secret } : {} });
      const state = await answer.json();
      return answer.ok || state.problem ? state : { problem: "unknown" };
    } catch {
      if (left <= 1) return { problem: "offline" };
      await new Promise((go) => setTimeout(go, 1500));
    }
  }
}

function show(state) {
  done = new Set(state.done);
  only(state.agreed ? "studio" : "agreement");
  $("who").textContent = state.agreed ? state.name : "";
  $("count").textContent = `${done.size} / ${sentences.length} cümlə yazılıb`;
  $("minutes").textContent = `${Math.floor(state.seconds / 60)} dəqiqə`;
  $("bar").max = sentences.length;
  $("bar").value = done.size;
}

function move(to) {
  place = Math.max(0, Math.min(sentences.length - 1, to));
  $("sentence").textContent = sentences[place].text;
  $("listen").disabled = !done.has(sentences[place].id);
  $("back").disabled = place === 0;
  $("next").disabled = place === sentences.length - 1;
}

function nextOpen(from) {
  for (let step = 0; step < sentences.length; step++) {
    const at = (from + step) % sentences.length;
    if (!done.has(sentences[at].id)) return at;
  }
  return Math.min(from, sentences.length - 1);
}

async function microphone() {
  if (sound) return;
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) throw new DOMException("", "NotSupportedError");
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
  await context.audioWorklet.addModule("worklet.js");
  const tap = new AudioWorkletNode(context, "tap", { channelCount: 1, channelCountMode: "explicit" });
  let height = 0;
  tap.port.onmessage = ({ data }) => {
    if (chunks) chunks.push(data);
    height = data.reduce((top, x) => Math.max(top, Math.abs(x)), height * 0.95);
    $("level").style.transform = `scaleX(${chunks ? Math.min(1, height) : 0})`;
    $("level").className = height > 0.9 ? "high" : "";
  };
  source.connect(tap);
  stream.getAudioTracks()[0].onended = () => { sound = null; chunks = null; drawButton(); note("Mikrofon ayrıldı.", "bad"); };
  sound = context;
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

function drawButton() {
  $("record").textContent = chunks ? "Dayandır" : "Yaz";
  $("record").classList.toggle("on", Boolean(chunks));
  for (const id of ["listen", "back", "next"]) $(id).disabled = Boolean(chunks);
  if (!chunks) move(place);
}

async function record() {
  if (busy) return;
  busy = true;
  try {
    if (!chunks) {
      await microphone();
      await sound.resume();
      chunks = [];
      drawButton();
      note("Yazılır. Yarım saniyə susun, sonra oxuyun.");
      return;
    }
    const parts = chunks;
    chunks = null;
    drawButton();
    note("Göndərilir...");
    const result = await ask(`/clip/${sentences[place].id}`, wav(parts, sound.sampleRate), 4);
    if (result.problem) {
      const gap = result.problem === "noisy" ? ` Səs küydən ${Math.round(result.speech_db - result.noise_db)} dB yüksəkdir, ən azı 25 lazımdır.` : "";
      note(why(result) + gap, "bad");
      return;
    }
    const isNew = !done.has(sentences[place].id);
    show(result);
    move(nextOpen(place));
    if (done.size === sentences.length) note("Bütün cümlələr hazırdır. Çox sağ olun!", "good");
    else if (isNew && done.size === FIRST) note("İlk 10 cümlə hazırdır, çox sağ olun! İndi davam edə və ya sonra qayıda bilərsiniz.", "good");
    else note("Saxlandı. Növbəti cümləni oxuyun.", "good");
  } catch (error) {
    chunks = null;
    drawButton();
    note({ NotAllowedError: "Brauzerdə mikrofona icazə verin.", NotFoundError: "Mikrofon tapılmadı.",
      NotSupportedError: "Bu brauzer səs yaza bilmir. Linki Chrome və ya Safari-də açın." }[error.name] || "Mikrofon açılmadı. Səhifəni yeniləyin.", "bad");
  } finally {
    busy = false;
  }
}

$("record").onclick = record;
$("next").onclick = () => { if (!chunks && !busy) { move(place + 1); note(""); } };
$("back").onclick = () => { if (!chunks && !busy) { move(place - 1); note(""); } };
$("listen").onclick = async () => {
  if (chunks || busy) return;
  $("record").focus();  // so that Space records again
  try {
    const answer = await fetch(`${server}/clip/${sentences[place].id}`, { headers: secret ? { "X-Invite": secret } : {} });
    if (!answer.ok) throw new Error();
    const address = URL.createObjectURL(await answer.blob());
    const player = new Audio(address);
    player.onended = () => URL.revokeObjectURL(address);
    await player.play();
  } catch {
    note("Yazını dinləmək alınmadı.", "bad");
  }
};

$("agreement").onsubmit = async (event) => {
  event.preventDefault();
  if (busy) return;
  const form = { text: textHash, name: $("name").value, age: Number($("age").value),
    gender: document.querySelector("input[name=gender]:checked")?.value || "" };
  const wrong = form.name.trim().length < 3 ? "no_name" : !Number.isInteger(form.age) || form.age < 1 || form.age > 100 ? "no_age"
    : form.age < 18 ? "under_age" : !form.gender ? "no_gender" : "";
  $("formnote").textContent = wrong ? PROBLEMS[wrong] : $("adult").checked ? "" : "Razılıq mətnini oxuyub təsdiqləyin.";
  if ($("formnote").textContent) return;
  busy = true;
  $("agree").disabled = true;
  try {
    const state = await ask(joining ? "/join" : "/agree", JSON.stringify(form));
    if (state.problem) { $("formnote").textContent = why(state); return; }
    if (joining) {
      memory.set("join", secret);
      await enter(state.secret);
    } else {
      show(state);
      move(nextOpen(0));
    }
    note("");
  } finally {
    busy = false;
    $("agree").disabled = false;
  }
};

$("withdraw").onclick = async () => {
  if (chunks || busy || !confirm("Razılıq geri götürülsün? Yeni yazı saxlanmayacaq.")) return;
  const state = await ask("/withdraw", "", 3);
  if (state.problem || state.agreed !== false) { note(`Razılıq geri götürülmədi. ${why(state)}`, "bad"); return; }
  $("adult").checked = false;
  show(state);
  $("formnote").textContent = "Razılıq geri götürüldü.";
};

$("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    note("Link köçürüldü. Onu özünüzə göndərin.", "good");
  } catch {
    prompt("Linki köçürün:", location.href);
  }
};
$("other").onclick = () => {
  if (chunks || busy || !confirm("Bu cihazda başqa adam yazacaq? Davam etmək üçün əvvəlcə öz linkinizi köçürün.")) return;
  const join = memory.get("join");
  memory.set("person", "");
  history.replaceState(null, "", `#${join}`);
  location.reload();
};

document.onkeydown = (event) => {
  if (event.code !== "Space" || event.repeat || $("studio").hidden || event.target.closest?.("button, summary, input")) return;
  event.preventDefault();
  record();
};

async function enter(link, asNew = false) {
  secret = link;
  const state = await ask("/state", undefined, 3);
  if (state.problem) { closed(why(state)); return; }
  joining = Boolean(state.join);
  if (joining) {
    const known = memory.get("join") === link ? memory.get("person") : "";
    if (known && !asNew) {  // perhaps another person at the same computer
      only("known");
      $("same").onclick = () => enter(known);
      $("new").onclick = () => enter(link, true);
      return;
    }
  } else if (link) {  // a personal link; the local page has none
    memory.set("person", link);
    history.replaceState(null, "", `#${link}`);
  }
  $("later").hidden = !link;
  $("other").hidden = !memory.get("join");
  sentences = state.sentences || [];
  textHash = state.text_hash;
  $("text").textContent = state.text;
  if (joining) { $("agreement").reset(); $("who").textContent = ""; only("agreement"); return; }
  $("name").value = state.name;
  show(state);
  move(nextOpen(0));
}

window.onhashchange = () => location.reload();
if (server && !location.hash && !memory.get("person")) closed("Yazmaq üçün sizə göndərilən linki açın.");
else enter(location.hash.slice(1) || (server ? memory.get("person") : ""));

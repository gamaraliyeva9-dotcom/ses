"use strict";
const secret = location.hash.slice(1);
const headers = secret ? { "X-Invite": secret } : {};
const server = document.querySelector("meta[name=server]")?.content || "";  // empty: the page's own server
const $ = (id) => document.getElementById(id);
const PROBLEMS = {
  not_wav: "Yazı alınmadı. Yenidən yazın.", wrong_format: "Mikrofonun formatı uyğun deyil. Başqa mikrofon seçin.",
  wrong_length: "Yazı çox qısa və ya çox uzundur. Yenidən yazın.",
  too_loud: "Səs çox gurdur. Mikrofondan bir az uzaqlaşın.", too_quiet: "Səs çox zəifdir. Mikrofona yaxınlaşın.",
  noisy: "Otaq səs-küylüdür. Küyü azaldın və ya mikrofona yaxınlaşın.",
  cut: "Cümlənin əvvəli və ya sonu kəsilib. Düymədən sonra yarım saniyə susun.",
  wrong_words: "Cümlə yarımçıq və ya çox yavaş oxunub. Yenidən yazın.",
  not_agreed: "Razılıq yoxdur, yazı saxlanmadı.", text_changed: "Mətn dəyişib. Səhifəni yeniləyin.",
  no_name: "Adınızı və soyadınızı yazın.", too_many: "Bu cümlə çox yazılıb. Növbətiyə keçin.",
  bad_link: "Linkin vaxtı bitib. Onu sizə göndərən adama yazın.",
  storage: "Yazı diskə yazılmadı. Diskdə yer olduğuna baxın.",
};
let sentences = [], done = new Set(), place = 0, textHash = "", sound = null, chunks = null, busy = false;

function note(text, kind) { $("note").textContent = text; $("note").className = kind || ""; }

function show(state) {
  done = new Set(state.done);
  $("agreement").hidden = state.agreed;
  $("studio").hidden = !state.agreed;
  $("count").textContent = `${done.size} / ${sentences.length} cümlə, ${Math.floor(state.seconds / 60)} dəqiqə yazı`;
  $("bar").max = sentences.length;
  $("bar").value = done.size;
}

function move(to) {
  place = Math.max(0, Math.min(sentences.length - 1, to));
  $("sentence").textContent = sentences[place].text;
  $("listen").disabled = !done.has(sentences[place].id);
  $("back").disabled = place === 0;
}

function nextOpen() {
  for (let step = 1; step <= sentences.length; step++) {
    const at = (place + step) % sentences.length;
    if (!done.has(sentences[at].id)) return at;
  }
  return place;
}

async function send(path, body) {
  const answer = await fetch(server + path, { method: "POST", body, headers });
  return answer.json();
}

async function microphone() {
  if (sound) return;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: false },
  });
  const context = new AudioContext({ sampleRate: 48000 });
  await context.audioWorklet.addModule("worklet.js");
  const tap = new AudioWorkletNode(context, "tap", { channelCount: 1, channelCountMode: "explicit" });
  tap.port.onmessage = ({ data }) => {
    if (chunks) chunks.push(data);
    $("level").value = data.reduce((top, x) => Math.max(top, Math.abs(x)), $("level").value * 0.95);
  };
  context.createMediaStreamSource(stream).connect(tap);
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
  $("record").textContent = chunks ? "Dayandır (Boşluq)" : "Yaz (Boşluq)";
  $("sentence").className = chunks ? "on" : "";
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
    const result = await send(`/clip/${sentences[place].id}`, wav(parts, sound.sampleRate));
    if (result.problem) {
      const gap = result.problem === "noisy" ? ` Səs küydən ${Math.round(result.speech_db - result.noise_db)} dB yüksəkdir, ən azı 25 lazımdır.` : "";
      note((PROBLEMS[result.problem] || "Yazı saxlanmadı.") + gap, "bad");
      return;
    }
    show(result);
    const all = done.size === sentences.length;
    if (!all) move(nextOpen()); else move(place);
    note(all ? "Hamısı hazırdır. Təşəkkür edirik!" : "Saxlandı. Növbəti cümləni oxuyun.", "good");
  } catch (error) {
    chunks = null;
    drawButton();
    note(error.name === "NotAllowedError" ? "Brauzerdə mikrofona icazə verin." : "Alınmadı. Server işləyirmi?", "bad");
  } finally {
    busy = false;
  }
}

$("record").onclick = record;
$("next").onclick = () => { if (!chunks && !busy) move(place + 1); };
$("back").onclick = () => { if (!chunks && !busy) move(place - 1); };
$("listen").onclick = async () => {
  if (chunks || busy) return;
  const answer = await fetch(`${server}/clip/${sentences[place].id}`, { headers });
  if (!answer.ok) return;
  const address = URL.createObjectURL(await answer.blob());
  const player = new Audio(address);
  player.onended = () => URL.revokeObjectURL(address);
  player.play();
};
$("adult").onchange = $("name").oninput = () => {
  $("agree").disabled = !$("adult").checked || $("name").value.trim().length < 3;
};
$("agree").onclick = async () => {
  const state = await send("/agree", JSON.stringify({ text: textHash, name: $("name").value }));
  if (state.problem) alert(PROBLEMS[state.problem] || "Alınmadı."); else show(state);
};
$("withdraw").onclick = async () => {
  if (chunks || !confirm("Razılıq geri götürülsün? Yeni yazı saxlanmayacaq.")) return;
  show(await send("/withdraw", ""));
  $("adult").checked = false;
  $("agree").disabled = true;
};
document.onkeydown = (event) => {
  if (event.code !== "Space" || event.repeat || $("studio").hidden) return;
  event.preventDefault();
  record();
};

fetch(`${server}/state`, { headers }).then((answer) => answer.json()).then((state) => {
  if (state.problem) { $("closed").hidden = false; return; }
  sentences = state.sentences;
  textHash = state.text_hash;
  $("text").textContent = state.text;
  show(state);
  place = -1;
  move(done.size ? nextOpen() : 0);
}).catch(() => {
  $("closed").textContent = "Server cavab vermir. Bir az sonra səhifəni yeniləyin.";
  $("closed").hidden = false;
});

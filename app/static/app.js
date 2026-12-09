const state = {
  socket: null,
  stream: null,
  audioContext: null,
  processor: null,
  source: null,
  recording: false,
  samples: [],
  sampleCount: 0,
  transcript: "",
  searchTimer: null,
  activeEditId: null,
  toastTimer: null,
};

const $ = (selector) => document.querySelector(selector);
const recordButton = $("#record-button");
const liveTranscript = $("#live-transcript");
const saveButton = $("#save-button");
const copyButton = $("#copy-button");

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail || `Request failed (${response.status})`);
  }
  return response.status === 204 ? null : response.json();
}

function showToast(message, isError = false) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.add("visible");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove("visible"), 2800);
}

function setRecordingUi(recording, status = "") {
  state.recording = recording;
  recordButton.classList.toggle("recording", recording);
  recordButton.setAttribute("aria-label", recording ? "Stop recording" : "Start recording");
  $("#record-button-label").textContent = recording ? "Stop recording" : "Start speaking";
  $("#recorder-status").textContent = status || (recording ? "Listening to your voice…" : "Ready when you are");
  $("#recording-hint").textContent = recording ? "Speak naturally — your words appear as you talk" : "Press the button and start speaking";
  $("#waveform").classList.toggle("active", recording);
}

function renderTranscript() {
  if (!state.transcript.trim()) {
    liveTranscript.innerHTML = '<span class="transcript-placeholder">Your transcript will appear here…</span>';
  } else {
    liveTranscript.textContent = state.transcript;
  }
  const count = state.transcript.trim() ? state.transcript.trim().split(/\s+/).length : 0;
  $("#word-count").textContent = `${count} ${count === 1 ? "word" : "words"}`;
  saveButton.disabled = !state.transcript.trim();
  copyButton.disabled = !state.transcript.trim();
}

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
    .format(new Date(value));
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function iconSvg(kind) {
  if (kind === "edit") return '<svg viewBox="0 0 20 20" fill="none"><path d="m12.5 4.5 3 3M4 16l3.2-.7L16 6.5 13.5 4 4.7 12.8 4 16Z" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  if (kind === "delete") return '<svg viewBox="0 0 20 20" fill="none"><path d="M4.5 6h11m-9.5 0 .7 10h7.6l.7-10M8 6V4h4v2m-3 3v4m2-4v4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  return '<svg viewBox="0 0 20 20" fill="none"><path d="M10 3v9m0 0 3.5-3.5M10 12 6.5 8.5M4 13v2.5A1.5 1.5 0 0 0 5.5 17h9a1.5 1.5 0 0 0 1.5-1.5V13" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
}

async function loadHistory(query = "") {
  try {
    const items = await api(`/api/transcriptions?q=${encodeURIComponent(query)}`);
    $("#history-count").textContent = items.length;
    if (!items.length) {
      $("#history-list").innerHTML = `<div class="empty-state">${query ? "No transcripts match your search." : "Your saved transcripts will show up here."}</div>`;
      return;
    }
    $("#history-list").innerHTML = items.map((item) => `
      <article class="history-item" data-id="${item.id}">
        <div class="history-icon" aria-hidden="true"><svg viewBox="0 0 20 20" fill="none"><path d="M4 8v4m4-8v12m4-10v8m4-6v4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg></div>
        <div class="history-content">
          <h3 class="history-item-title">${escapeHtml(item.title)}</h3>
          <p class="history-excerpt">${escapeHtml(item.text)}</p>
          <div class="history-meta"><span>${formatDate(item.updated_at)}</span><span>·</span><span class="language-tag">${escapeHtml(languageName(item.language))}</span></div>
        </div>
        <div class="history-actions">
          <button class="icon-button download" type="button" aria-label="Copy transcript" title="Copy transcript" data-action="copy">${iconSvg("copy")}</button>
          <button class="icon-button" type="button" aria-label="Edit transcript" title="Edit transcript" data-action="edit">${iconSvg("edit")}</button>
          <button class="icon-button delete" type="button" aria-label="Delete transcript" title="Delete transcript" data-action="delete">${iconSvg("delete")}</button>
        </div>
      </article>`).join("");
    $("#history-list").querySelectorAll(".history-item").forEach((row, index) => {
      const item = items[index];
      row.querySelector('[data-action="copy"]').addEventListener("click", async () => {
        await navigator.clipboard.writeText(item.text);
        showToast("Transcript copied to clipboard.");
      });
      row.querySelector('[data-action="edit"]').addEventListener("click", () => openEdit(item));
      row.querySelector('[data-action="delete"]').addEventListener("click", () => deleteItem(item));
    });
  } catch (error) {
    showToast(error.message, true);
  }
}

function languageName(code) {
  return ({ hi: "Hindi", en: "English", auto: "Auto-detected" })[code] || code.toUpperCase();
}

function downsampleTo16k(buffer, inputRate) {
  if (inputRate === 16000) return buffer;
  const ratio = inputRate / 16000;
  const outputLength = Math.floor(buffer.length / ratio);
  const output = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const position = i * ratio;
    const left = Math.floor(position);
    const right = Math.min(left + 1, buffer.length - 1);
    const fraction = position - left;
    output[i] = buffer[left] * (1 - fraction) + buffer[right] * fraction;
  }
  return output;
}

function toInt16(samples) {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = sample < 0 ? sample * 32768 : sample * 32767;
  }
  return pcm;
}

function startAudioFrames() {
  const inputRate = state.audioContext.sampleRate;
  state.processor = state.audioContext.createScriptProcessor(4096, 1, 1);
  state.source = state.audioContext.createMediaStreamSource(state.stream);
  state.processor.onaudioprocess = (event) => {
    if (!state.recording || state.socket?.readyState !== WebSocket.OPEN) return;
    const samples = downsampleTo16k(event.inputBuffer.getChannelData(0), inputRate);
    state.samples.push(samples);
    state.sampleCount += samples.length;
    const chunkSize = 16000 * 4;
    if (state.sampleCount >= chunkSize) {
      const chunk = new Float32Array(state.sampleCount);
      let offset = 0;
      for (const part of state.samples) {
        chunk.set(part, offset);
        offset += part.length;
      }
      const pcm = toInt16(chunk);
      state.socket.send(pcm.buffer);
      state.samples = [];
      state.sampleCount = 0;
    }
  };
  state.source.connect(state.processor);
  state.processor.connect(state.audioContext.destination);
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
    showToast("This browser does not support microphone recording.", true);
    return;
  }
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    state.audioContext = new AudioContext();
    state.transcript = "";
    renderTranscript();
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    state.socket = new WebSocket(`${protocol}//${location.host}/api/transcribe/live`);
    state.socket.onopen = () => {
      state.socket.send(JSON.stringify({ type: "configure", language: $("#language-select").value }));
      setRecordingUi(true, "Listening to your voice…");
      startAudioFrames();
    };
    state.socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.type === "transcript" && message.text) {
        state.transcript = `${state.transcript}${state.transcript ? " " : ""}${message.text}`.trim();
        renderTranscript();
      } else if (message.type === "error") {
        showToast(message.message, true);
      }
    };
    state.socket.onerror = () => {
      showToast("Could not connect to the transcription service.", true);
      stopRecording();
    };
    state.socket.onclose = () => {
      if (state.recording) stopRecording();
    };
  } catch (error) {
    stopRecording();
    showToast(error.name === "NotAllowedError" ? "Allow microphone access in your browser to start." : error.message, true);
  }
}

function stopRecording() {
  if (state.sampleCount && state.socket?.readyState === WebSocket.OPEN) {
    const remaining = new Float32Array(state.sampleCount);
    let offset = 0;
    for (const part of state.samples) {
      remaining.set(part, offset);
      offset += part.length;
    }
    state.socket.send(toInt16(remaining).buffer);
  }
  state.recording = false;
  if (state.processor) {
    state.processor.disconnect();
    state.processor.onaudioprocess = null;
    state.processor = null;
  }
  if (state.source) {
    state.source.disconnect();
    state.source = null;
  }
  if (state.socket && state.socket.readyState < WebSocket.CLOSING) state.socket.close();
  state.socket = null;
  if (state.stream) {
    state.stream.getTracks().forEach((track) => track.stop());
    state.stream = null;
  }
  if (state.audioContext && state.audioContext.state !== "closed") state.audioContext.close();
  state.audioContext = null;
  state.samples = [];
  state.sampleCount = 0;
  setRecordingUi(false);
}

function openEdit(item) {
  state.activeEditId = item.id;
  $("#edit-title").value = item.title;
  $("#edit-text").value = item.text;
  $("#edit-dialog").showModal();
}

async function deleteItem(item) {
  if (!window.confirm(`Delete “${item.title}”? This cannot be undone.`)) return;
  try {
    await api(`/api/transcriptions/${item.id}`, { method: "DELETE" });
    showToast("Transcript deleted.");
    loadHistory($("#search-input").value.trim());
  } catch (error) {
    showToast(error.message, true);
  }
}

recordButton.addEventListener("click", () => state.recording ? stopRecording() : startRecording());

saveButton.addEventListener("click", async () => {
  saveButton.disabled = true;
  try {
    const language = $("#language-select").value;
    await api("/api/transcriptions", {
      method: "POST",
      body: JSON.stringify({ text: state.transcript.trim(), language }),
    });
    state.transcript = "";
    renderTranscript();
    showToast("Transcript saved to your history.");
    loadHistory($("#search-input").value.trim());
  } catch (error) {
    saveButton.disabled = false;
    showToast(error.message, true);
  }
});

copyButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(state.transcript);
    showToast("Transcript copied to clipboard.");
  } catch {
    showToast("Could not access the clipboard.", true);
  }
});

$("#search-input").addEventListener("input", (event) => {
  clearTimeout(state.searchTimer);
  state.searchTimer = setTimeout(() => loadHistory(event.target.value.trim()), 180);
});

$("#edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = $("#edit-save");
  button.disabled = true;
  try {
    await api(`/api/transcriptions/${state.activeEditId}`, {
      method: "PUT",
      body: JSON.stringify({ title: $("#edit-title").value.trim(), text: $("#edit-text").value.trim() }),
    });
    $("#edit-dialog").close();
    showToast("Transcript updated.");
    loadHistory($("#search-input").value.trim());
  } catch (error) {
    showToast(error.message, true);
  } finally {
    button.disabled = false;
  }
});

$("#language-select").addEventListener("change", () => {
  if (state.recording && state.socket?.readyState === WebSocket.OPEN) {
    state.socket.send(JSON.stringify({ type: "configure", language: $("#language-select").value }));
  }
});

document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    $("#search-input").focus();
  }
  if (event.key === "Escape" && $("#edit-dialog").open) $("#edit-dialog").close();
});

loadHistory();

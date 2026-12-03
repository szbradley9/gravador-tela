// Rec — gravador de tela local
// Fluxo: getDisplayMedia + getUserMedia → AudioContext (mix) → MediaRecorder → Blob → download.
// Nada é enviado para servidor. Estado em memória + preferências no localStorage.

(() => {
  "use strict";

  /* ---------- Configuração ---------- */

  const STORAGE_KEY = "rec:preferencias";

  const DEFAULTS = {
    quality: "high",
    fps: 30,
    countdown: 3,
    micEnabled: true,
    systemAudio: true,
    micId: "default",
  };

  const QUALITY = {
    high: {
      label: "Alta",
      bitrate: 8_000_000,
      width: 1920,
      height: 1080,
      hint: "Melhor nitidez para texto em tela. Arquivo maior.",
    },
    balanced: {
      label: "Equilibrada",
      bitrate: 5_000_000,
      width: 1920,
      height: 1080,
      hint: "Bom equilíbrio entre nitidez e tamanho do arquivo.",
    },
    light: {
      label: "Leve",
      bitrate: 2_500_000,
      width: 1280,
      height: 720,
      hint: "Arquivo menor, indicado para máquinas mais simples.",
    },
  };

  // MP4 quando o navegador suporta; WebM como plano B.
  const MIME_CANDIDATES = [
    { mime: "video/mp4;codecs=avc1.42E01E,mp4a.40.2", ext: "mp4" },
    { mime: "video/mp4", ext: "mp4" },
    { mime: "video/webm;codecs=vp9,opus", ext: "webm" },
    { mime: "video/webm;codecs=vp8,opus", ext: "webm" },
    { mime: "video/webm", ext: "webm" },
  ];

  const ACTIVE_PHASES = ["requesting", "countdown", "recording", "paused", "processing"];

  /* ---------- Elementos ---------- */

  const $ = (id) => document.getElementById(id);

  const els = {
    supportBanner: $("supportBanner"),
    screen: $("screen"),
    preview: $("preview"),
    playback: $("playback"),
    placeholder: $("placeholder"),
    countdownOverlay: $("countdownOverlay"),
    countdownNumber: $("countdownNumber"),
    liveBadge: $("liveBadge"),
    liveTimer: $("liveTimer"),
    pausedOverlay: $("pausedOverlay"),
    preparingOverlay: $("preparingOverlay"),

    recordBtn: $("recordBtn"),
    recordLabel: $("recordLabel"),
    liveActions: $("liveActions"),
    muteBtn: $("muteBtn"),
    muteIcon: $("muteIcon"),
    muteLabel: $("muteLabel"),
    pauseBtn: $("pauseBtn"),
    pauseIcon: $("pauseIcon"),
    pauseLabel: $("pauseLabel"),
    stopBtn: $("stopBtn"),
    reviewActions: $("reviewActions"),
    discardBtn: $("discardBtn"),
    downloadBtn: $("downloadBtn"),

    statusText: $("statusText"),
    statusMeta: $("statusMeta"),
    resultMeta: $("resultMeta"),
    resultHint: $("resultHint"),

    qualitySelect: $("qualitySelect"),
    qualityHint: $("qualityHint"),
    fpsGroup: $("fpsGroup"),
    fpsButtons: Array.from(document.querySelectorAll("[data-fps]")),
    countdownSelect: $("countdownSelect"),
    micEnabled: $("micEnabled"),
    micSelect: $("micSelect"),
    micTestBtn: $("micTestBtn"),
    micTestLabel: $("micTestLabel"),
    micMeterFill: $("micMeterFill"),
    micHint: $("micHint"),
    systemAudio: $("systemAudio"),
    resetBtn: $("resetBtn"),

    toast: $("toast"),
    toastText: $("toastText"),
    toastIcon: $("toastIcon"),
    toastClose: $("toastClose"),
  };

  /* ---------- Estado ---------- */

  let prefs = { ...DEFAULTS };

  const state = {
    supported: false,
    phase: "idle",
    displayStream: null,
    micStream: null,
    mixedStream: null,
    audioCtx: null,
    recorder: null,
    chunks: [],
    bytes: 0,
    mime: "",
    ext: "webm",
    startedAt: 0,
    pausedAt: 0,
    pausedTotal: 0,
    timerId: null,
    countdownId: null,
    countdownLeft: 0,
    actualVideo: null,
    micMuted: false,
    finalizing: false,
    blob: null,
    url: null,
    lastTake: null,
    downloaded: false,
    testStream: null,
    testCtx: null,
    meterAnalyser: null,
    meterData: null,
    meterLevel: 0,
    meterRaf: 0,
    testPending: false,
    devicesLabeled: false,
  };

  let toastTimer = 0;

  /* ---------- Preferências ---------- */

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      prefs = { ...DEFAULTS, ...saved };
    } catch {
      prefs = { ...DEFAULTS };
    }

    if (!QUALITY[prefs.quality]) prefs.quality = DEFAULTS.quality;
    prefs.fps = Number(prefs.fps) === 60 ? 60 : 30;
    prefs.countdown = [0, 3, 5].includes(Number(prefs.countdown))
      ? Number(prefs.countdown)
      : DEFAULTS.countdown;
    prefs.micEnabled = prefs.micEnabled !== false;
    prefs.systemAudio = prefs.systemAudio !== false;
    prefs.micId = typeof prefs.micId === "string" && prefs.micId ? prefs.micId : "default";
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
    } catch {
      /* localStorage indisponível: seguir sem persistir */
    }
  }

  function syncPrefsToUI() {
    els.qualitySelect.value = prefs.quality;
    els.countdownSelect.value = String(prefs.countdown);
    els.micEnabled.checked = prefs.micEnabled;
    els.systemAudio.checked = prefs.systemAudio;
    els.fpsButtons.forEach((button) => {
      const active = Number(button.dataset.fps) === prefs.fps;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    updateQualityHint();
    updateIdleMeta();
  }

  function updateQualityHint() {
    const quality = QUALITY[prefs.quality] || QUALITY.high;
    els.qualityHint.textContent = quality.hint;
  }

  function updateIdleMeta() {
    if (state.phase !== "idle" && state.phase !== "review") return;
    const quality = QUALITY[prefs.quality] || QUALITY.high;
    const audio = [];
    if (prefs.micEnabled) audio.push("microfone");
    if (prefs.systemAudio) audio.push("sistema");
    els.statusMeta.textContent = `${quality.label} · ${prefs.fps} fps · ${
      audio.length ? audio.join(" + ") : "sem áudio"
    }`;
  }

  function updateMicHint() {
    if (!prefs.micEnabled) {
      els.micHint.textContent = "Microfone desativado. A gravação sairá sem a sua voz.";
      return;
    }
    els.micHint.textContent = state.devicesLabeled
      ? "Escolha a entrada e clique em Testar para conferir o nível."
      : "Clique em testar para liberar o microfone e ver os nomes.";
  }

  /* ---------- Utilidades ---------- */

  function formatBytes(bytes) {
    if (!bytes) return "0 KB";
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
  }

  function formatClock(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function makeFileName(ext) {
    const date = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
      date.getHours()
    )}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
    return `rec-${stamp}.${ext}`;
  }

  function activeElapsed() {
    if (!state.startedAt) return 0;
    const end = state.pausedAt || performance.now();
    return Math.max(0, end - state.startedAt - state.pausedTotal);
  }

  function notify(message, type = "info") {
    els.toastText.textContent = message;
    els.toast.classList.toggle("toast--warning", type === "warning");
    if (els.toastIcon) {
      els.toastIcon.setAttribute("href", type === "warning" ? "#i-alert" : "#i-check");
    }
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(
      () => {
        els.toast.hidden = true;
      },
      type === "warning" ? 9000 : 5500
    );
  }

  function setPhase(phase) {
    state.phase = phase;
    render();
  }

  function cleanupStreams() {
    stopTimer();
    stopMeter();

    if (state.displayStream) {
      state.displayStream.getTracks().forEach((track) => track.stop());
      state.displayStream = null;
    }
    if (state.micStream) {
      state.micStream.getTracks().forEach((track) => track.stop());
      state.micStream = null;
    }
    if (state.mixedStream) {
      state.mixedStream.getTracks().forEach((track) => {
        if (track.readyState !== "ended") track.stop();
      });
      state.mixedStream = null;
    }
    if (state.audioCtx) {
      state.audioCtx.close().catch(() => {});
      state.audioCtx = null;
    }

    els.preview.srcObject = null;
    els.preview.hidden = true;

    state.recorder = null;
    state.chunks = [];
    state.bytes = 0;
    state.startedAt = 0;
    state.pausedAt = 0;
    state.pausedTotal = 0;
    state.actualVideo = null;
    state.micMuted = false;
  }

  /* ---------- Microfone ---------- */

  function buildMicConstraints() {
    const audio = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    };
    if (prefs.micId && prefs.micId !== "default") {
      audio.deviceId = { exact: prefs.micId };
    }
    return { audio };
  }

  async function getMicStream() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new DOMException("getUserMedia indisponível", "NotSupportedError");
    }
    try {
      return await navigator.mediaDevices.getUserMedia(buildMicConstraints());
    } catch (error) {
      if (error.name === "OverconstrainedError" || error.name === "NotFoundError") {
        prefs.micId = "default";
        savePrefs();
        return navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
      }
      throw error;
    }
  }

  function micErrorMessage(error) {
    switch (error.name) {
      case "NotAllowedError":
      case "SecurityError":
        return "Permissão do microfone negada — o vídeo segue sem a sua voz.";
      case "NotFoundError":
        return "Nenhum microfone encontrado — o vídeo segue sem a sua voz.";
      case "NotReadableError":
        return "O microfone está em uso por outro programa — o vídeo segue sem a sua voz.";
      default:
        return "Não foi possível acessar o microfone — o vídeo segue sem a sua voz.";
    }
  }

  async function listDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return;

    let devices = [];
    try {
      devices = await navigator.mediaDevices.enumerateDevices();
    } catch {
      return;
    }

    const inputs = devices.filter(
      (device) => device.kind === "audioinput" && device.deviceId && device.deviceId !== "communications"
    );
    state.devicesLabeled = inputs.some((device) => device.label);

    const fragment = document.createDocumentFragment();
    const defaultOption = document.createElement("option");
    defaultOption.value = "default";
    defaultOption.textContent = "Padrão do sistema";
    fragment.append(defaultOption);

    const seen = new Set();
    let index = 0;
    inputs.forEach((device) => {
      if (seen.has(device.deviceId)) return;
      seen.add(device.deviceId);
      index += 1;
      const option = document.createElement("option");
      option.value = device.deviceId;
      option.textContent = device.label || `Microfone ${index}`;
      fragment.append(option);
    });

    els.micSelect.replaceChildren(fragment);

    const savedExists = Array.from(els.micSelect.options).some(
      (option) => option.value === prefs.micId
    );

    // Antes da permissão o navegador esconde os nomes (e às vezes os ids).
    // Só descartamos a escolha salva quando já temos os dispositivos rotulados.
    if (state.devicesLabeled && !savedExists) {
      prefs.micId = "default";
      savePrefs();
    }
    els.micSelect.value = savedExists ? prefs.micId : "default";

    updateMicHint();
    updateControlStates();
  }

  /* ---------- Medidor de nível ---------- */

  function startMeter(analyser) {
    stopMeter();
    state.meterAnalyser = analyser;
    state.meterData = new Uint8Array(analyser.fftSize);
    state.meterLevel = 0;

    const loop = () => {
      if (!state.meterAnalyser) return;

      state.meterAnalyser.getByteTimeDomainData(state.meterData);
      let sum = 0;
      for (let i = 0; i < state.meterData.length; i += 1) {
        const value = (state.meterData[i] - 128) / 128;
        sum += value * value;
      }
      const rms = Math.sqrt(sum / state.meterData.length);
      const target = Math.min(100, rms * 260);
      state.meterLevel = state.meterLevel * 0.62 + target * 0.38;
      els.micMeterFill.style.width = `${state.meterLevel.toFixed(1)}%`;

      state.meterRaf = requestAnimationFrame(loop);
    };
    loop();
  }

  function stopMeter() {
    if (state.meterRaf) cancelAnimationFrame(state.meterRaf);
    state.meterRaf = 0;
    state.meterAnalyser = null;
    state.meterData = null;
    state.meterLevel = 0;
    if (els.micMeterFill) els.micMeterFill.style.width = "0%";
  }

  function setupTestAnalyser(stream) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    state.testCtx = new AudioCtx();
    const source = state.testCtx.createMediaStreamSource(stream);
    const analyser = state.testCtx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    startMeter(analyser);
  }

  function stopMicTest() {
    if (state.testCtx) {
      state.testCtx.close().catch(() => {});
      state.testCtx = null;
    }
    if (state.testStream) {
      state.testStream.getTracks().forEach((track) => track.stop());
      state.testStream = null;
    }
    stopMeter();
    if (els.micTestLabel) els.micTestLabel.textContent = "Testar";
    if (els.micTestBtn) els.micTestBtn.classList.remove("is-testing");
  }

  async function startMicTest() {
    if (state.testStream) {
      stopMicTest();
      updateControlStates();
      return;
    }
    if (!state.supported) {
      notify("Seu navegador não suporta captura de mídia.", "warning");
      return;
    }

    state.testPending = true;
    updateControlStates();

    try {
      const stream = await getMicStream();
      state.testStream = stream;
      stream.getAudioTracks()[0]?.addEventListener("ended", stopMicTest, { once: true });
      setupTestAnalyser(stream);
      els.micTestLabel.textContent = "Parar";
      els.micTestBtn.classList.add("is-testing");
      await listDevices();
    } catch (error) {
      notify(micErrorMessage(error), "warning");
      stopMicTest();
    } finally {
      state.testPending = false;
      updateControlStates();
    }
  }

  /* ---------- Gravação ---------- */

  function pickMime() {
    if (typeof MediaRecorder === "undefined") return { mime: "", ext: "webm" };
    for (const candidate of MIME_CANDIDATES) {
      if (MediaRecorder.isTypeSupported(candidate.mime)) return candidate;
    }
    return { mime: "", ext: "webm" };
  }

  function setupRecorder() {
    const quality = QUALITY[prefs.quality] || QUALITY.high;
    const choice = pickMime();
    state.mime = choice.mime;
    state.ext = choice.ext;
    state.chunks = [];
    state.bytes = 0;

    const options = {
      videoBitsPerSecond: quality.bitrate,
      audioBitsPerSecond: 128_000,
    };
    if (choice.mime) options.mimeType = choice.mime;

    let recorder;
    try {
      recorder = new MediaRecorder(state.mixedStream, options);
    } catch {
      try {
        recorder = new MediaRecorder(state.mixedStream);
      } catch {
        return false;
      }
    }

    recorder.addEventListener("dataavailable", (event) => {
      if (event.data && event.data.size > 0) {
        state.chunks.push(event.data);
        state.bytes += event.data.size;
        updateLiveMeta();
      }
    });

    recorder.addEventListener("stop", finalizeRecording, { once: true });

    recorder.addEventListener("error", (event) => {
      notify(`Erro ao gravar: ${event.error?.name || "desconhecido"}.`, "warning");
      stopRecording();
    });

    state.recorder = recorder;
    state.mime = recorder.mimeType || choice.mime;
    state.ext = state.mime.includes("mp4") ? "mp4" : "webm";
    return true;
  }

  function startRecorder() {
    if (!state.recorder || state.recorder.state !== "inactive") return;
    try {
      state.recorder.start(1000);
    } catch {
      cleanupStreams();
      setPhase("idle");
      notify("Não foi possível iniciar o MediaRecorder.", "warning");
      return;
    }

    state.startedAt = performance.now();
    state.pausedAt = 0;
    state.pausedTotal = 0;
    state.bytes = 0;
    setPhase("recording");
    startTimer();
    updateTimer();
  }

  function startCountdown(seconds) {
    state.countdownLeft = seconds;
    els.countdownNumber.textContent = String(seconds);
    setPhase("countdown");

    state.countdownId = window.setInterval(() => {
      state.countdownLeft -= 1;
      if (state.countdownLeft <= 0) {
        clearInterval(state.countdownId);
        state.countdownId = null;
        startRecorder();
      } else {
        els.countdownNumber.textContent = String(state.countdownLeft);
        els.statusText.textContent = `Gravando em ${state.countdownLeft}…`;
      }
    }, 1000);
  }

  function cancelCountdown() {
    if (state.countdownId) {
      clearInterval(state.countdownId);
      state.countdownId = null;
    }
    cleanupStreams();
    setPhase("idle");
    notify("Gravação cancelada.");
  }

  async function startRecording() {
    if (!state.supported) {
      notify("Use Chrome, Edge ou Firefox atualizados para gravar a tela.", "warning");
      return;
    }
    if (ACTIVE_PHASES.includes(state.phase)) return;

    if (state.phase === "review") discardTake({ silent: true });

    stopMicTest();
    setPhase("requesting");

    const quality = QUALITY[prefs.quality] || QUALITY.high;
    const fps = prefs.fps;

    let display;
    try {
      display = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: fps, max: fps },
          width: { ideal: quality.width },
          height: { ideal: quality.height },
        },
        audio: prefs.systemAudio,
        selfBrowserSurface: "exclude",
        surfaceSwitching: "include",
        systemAudio: "include",
        monitorTypeSurfaces: "include",
      });
    } catch (error) {
      cleanupStreams();
      setPhase("idle");
      if (error.name === "NotAllowedError") {
        notify("Gravação cancelada. Nenhuma tela foi escolhida.");
      } else if (error.name === "NotSupportedError") {
        notify(
          "Este navegador não captura áudio do sistema. Desative essa opção e tente de novo.",
          "warning"
        );
      } else {
        notify(`Não foi possível capturar a tela: ${error.name}.`, "warning");
      }
      return;
    }

    const videoTrack = display.getVideoTracks()[0];
    if (!videoTrack) {
      display.getTracks().forEach((track) => track.stop());
      setPhase("idle");
      notify("A captura não trouxe nenhum vídeo. Tente escolher outra tela.", "warning");
      return;
    }

    state.displayStream = display;
    state.actualVideo = videoTrack.getSettings();
    videoTrack.addEventListener("ended", handleShareEnded, { once: true });

    els.preview.srcObject = display;
    els.preview.hidden = false;
    els.preview.play().catch(() => {
      /* autoplay bloqueado: o stream continua anexado */
    });

    let mic = null;
    let micWarning = null;
    if (prefs.micEnabled) {
      try {
        mic = await getMicStream();
        state.micStream = mic;
        state.micMuted = false;
        await listDevices();
      } catch (error) {
        micWarning = micErrorMessage(error);
      }
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      cleanupStreams();
      setPhase("idle");
      notify("Seu navegador não suporta Web Audio.", "warning");
      return;
    }

    const ctx = new AudioCtx();
    try {
      await ctx.resume();
    } catch {
      /* alguns navegadores já iniciam em running */
    }
    const destination = ctx.createMediaStreamDestination();

    display.getAudioTracks().forEach((track) => {
      const source = ctx.createMediaStreamSource(new MediaStream([track]));
      source.connect(destination);
    });

    if (mic) {
      const micSource = ctx.createMediaStreamSource(mic);
      micSource.connect(destination);

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      micSource.connect(analyser);
      startMeter(analyser);
    } else {
      stopMeter();
    }

    let systemAudioWarning = "";
    if (prefs.systemAudio && display.getAudioTracks().length === 0) {
      // Aviso montado junto com o do microfone, para um não sobrescrever o outro.
      systemAudioWarning =
        "Sem áudio do sistema: marque “Compartilhar áudio” na janela do navegador para incluir os sons do computador.";
    }

    state.audioCtx = ctx;
    state.mixedStream = new MediaStream([
      ...display.getVideoTracks(),
      ...destination.stream.getAudioTracks(),
    ]);

    if (!setupRecorder()) {
      cleanupStreams();
      setPhase("idle");
      notify("Não foi possível preparar o gravador neste navegador.", "warning");
      return;
    }

    const warnings = [micWarning, systemAudioWarning].filter(Boolean);
    if (warnings.length) notify(warnings.join(" "), "warning");

    if (prefs.countdown > 0) {
      startCountdown(prefs.countdown);
    } else {
      startRecorder();
    }
  }

  function stopRecording() {
    if (state.phase === "countdown") {
      cancelCountdown();
      return;
    }
    if (!state.recorder || state.recorder.state === "inactive") return;
    setPhase("processing");
    try {
      state.recorder.stop();
    } catch {
      finalizeRecording();
    }
  }

  function togglePause() {
    if (!state.recorder) return;

    if (state.phase === "recording") {
      try {
        state.recorder.pause();
      } catch {
        return;
      }
      state.pausedAt = performance.now();
      setPhase("paused");
      return;
    }

    if (state.phase === "paused") {
      try {
        state.recorder.resume();
      } catch {
        return;
      }
      state.pausedTotal += performance.now() - state.pausedAt;
      state.pausedAt = 0;
      setPhase("recording");
    }
  }

  function toggleMute() {
    if (!state.micStream) return;
    const track = state.micStream.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    state.micMuted = !track.enabled;
    render();
  }

  function finalizeRecording() {
    if (state.finalizing) return;
    state.finalizing = true;

    const duration = activeElapsed();
    const mime = state.mime || state.recorder?.mimeType || "video/webm";
    const chunks = state.chunks.slice();
    const blob = new Blob(chunks, { type: mime });
    const ext = state.ext || (mime.includes("mp4") ? "mp4" : "webm");
    const video = state.actualVideo;
    const size = blob.size;

    cleanupStreams();
    state.finalizing = false;

    if (size === 0) {
      setPhase("idle");
      notify("A gravação ficou vazia. Tente novamente.", "warning");
      return;
    }

    revokeTake();
    state.blob = blob;
    state.url = URL.createObjectURL(blob);
    state.downloaded = false;

    const name = makeFileName(ext);
    state.lastTake = {
      name,
      size,
      duration,
      width: video?.width || 0,
      height: video?.height || 0,
      ext,
    };

    els.playback.src = state.url;
    els.playback.hidden = false;
    els.downloadBtn.href = state.url;
    els.downloadBtn.download = name;

    const resolution =
      state.lastTake.width && state.lastTake.height
        ? `${state.lastTake.width}×${state.lastTake.height}`
        : "resolução da tela";
    els.resultMeta.textContent = `${name} · ${formatBytes(size)} · ${formatClock(
      duration
    )} · ${resolution}`;
    els.resultMeta.hidden = false;

    setPhase("review");
    notify("Gravação pronta. Baixe o arquivo ou grave de novo.");
  }

  function revokeTake() {
    if (state.url) URL.revokeObjectURL(state.url);
    state.url = null;
    state.blob = null;
    state.lastTake = null;
    state.downloaded = false;
    els.playback.removeAttribute("src");
    els.playback.load();
    els.downloadBtn.removeAttribute("href");
    els.downloadBtn.download = "";
  }

  function requestRecording() {
    if (state.phase === "review" && state.blob && !state.downloaded) {
      const goAhead = window.confirm(
        "A gravação atual ainda não foi baixada. Descartar e gravar de novo?"
      );
      if (!goAhead) return;
    }
    startRecording();
  }

  function discardTake({ silent = false } = {}) {
    const hadTake = Boolean(state.url);
    revokeTake();
    els.resultMeta.hidden = true;
    els.resultMeta.textContent = "";
    setPhase("idle");
    if (hadTake && !silent) notify("Gravação descartada.");
  }

  function handleShareEnded() {
    if (state.phase === "countdown") {
      cancelCountdown();
      notify("O compartilhamento da tela foi encerrado.", "warning");
      return;
    }
    if (state.phase === "recording" || state.phase === "paused") {
      stopRecording();
      notify("O compartilhamento da tela foi encerrado. A gravação foi finalizada.");
    }
  }

  /* ---------- Tempo e status ---------- */

  function startTimer() {
    stopTimer();
    state.timerId = window.setInterval(updateTimer, 250);
  }

  function stopTimer() {
    if (state.timerId) clearInterval(state.timerId);
    state.timerId = null;
  }

  function updateTimer() {
    els.liveTimer.textContent = formatClock(activeElapsed());
    updateLiveMeta();
  }

  function updateLiveMeta() {
    if (state.phase !== "recording" && state.phase !== "paused") return;
    const parts = [];
    if (state.actualVideo?.width && state.actualVideo?.height) {
      parts.push(`${state.actualVideo.width}×${state.actualVideo.height}`);
    }
    parts.push(formatBytes(state.bytes));
    if (state.ext) parts.push(state.ext.toUpperCase());
    els.statusMeta.textContent = parts.join(" · ");
  }

  /* ---------- Render ---------- */

  function render() {
    const phase = state.phase;
    const live = phase === "recording" || phase === "paused";
    const busy = phase === "requesting" || phase === "processing";
    const review = phase === "review";
    const countdown = phase === "countdown";

    els.screen.dataset.phase = phase;
    els.liveBadge.hidden = !live;
    els.pausedOverlay.hidden = phase !== "paused";
    els.liveActions.hidden = !live;
    els.reviewActions.hidden = !review;
    els.playback.hidden = !review;
    els.resultHint.hidden = !review;
    els.countdownOverlay.hidden = !countdown;
    els.preparingOverlay.hidden = !busy;

    const showPreview = busy || countdown || live;
    els.preview.hidden = !showPreview;
    els.placeholder.hidden = showPreview || review;

    els.recordBtn.hidden = live || busy;
    els.recordBtn.disabled = !state.supported;
    els.recordLabel.textContent = review
      ? "Gravar novamente"
      : countdown
        ? "Cancelar"
        : "Iniciar gravação";

    els.muteBtn.hidden = !live || !state.micStream;
    els.muteBtn.setAttribute("aria-pressed", String(state.micMuted));
    els.muteIcon.setAttribute("href", state.micMuted ? "#i-mic-off" : "#i-mic");
    els.muteLabel.textContent = state.micMuted ? "Ativar microfone" : "Silenciar microfone";
    els.muteBtn.title = state.micMuted ? "Ativar microfone (M)" : "Silenciar microfone (M)";

    els.pauseIcon.setAttribute("href", phase === "paused" ? "#i-play" : "#i-pause");
    els.pauseLabel.textContent = phase === "paused" ? "Retomar" : "Pausar";
    els.pauseBtn.title = phase === "paused" ? "Retomar (P)" : "Pausar (P)";

    switch (phase) {
      case "idle":
        els.statusText.textContent = "Pronto para gravar";
        updateIdleMeta();
        break;
      case "requesting":
        els.statusText.textContent = "Aguardando você escolher a tela…";
        els.statusMeta.textContent = "A janela do navegador está aberta";
        break;
      case "countdown":
        els.statusText.textContent = `Gravando em ${state.countdownLeft}…`;
        els.statusMeta.textContent = "Prepare a cena";
        break;
      case "recording":
        els.statusText.textContent = "Gravando";
        updateLiveMeta();
        break;
      case "paused":
        els.statusText.textContent = "Gravação pausada";
        updateLiveMeta();
        break;
      case "processing":
        els.statusText.textContent = "Finalizando o vídeo…";
        els.statusMeta.textContent = "Só um instante";
        break;
      case "review":
        els.statusText.textContent = "Gravação pronta";
        els.statusMeta.textContent = "Baixe o arquivo ou grave de novo";
        break;
      default:
        break;
    }

    updateControlStates();
  }

  function updateControlStates() {
    const locked = ACTIVE_PHASES.includes(state.phase);
    const micOn = prefs.micEnabled;

    els.qualitySelect.disabled = locked;
    els.countdownSelect.disabled = locked;
    els.fpsButtons.forEach((button) => {
      button.disabled = locked;
    });
    els.micEnabled.disabled = locked;
    els.systemAudio.disabled = locked;
    els.resetBtn.disabled = locked;
    els.micSelect.disabled = locked || !micOn;
    els.micTestBtn.disabled = locked || !micOn || state.testPending;
  }

  /* ---------- Eventos ---------- */

  function bindEvents() {
    els.recordBtn.addEventListener("click", () => {
      if (state.phase === "countdown") {
        cancelCountdown();
        return;
      }
      if (ACTIVE_PHASES.includes(state.phase)) return;
      requestRecording();
    });

    els.stopBtn.addEventListener("click", stopRecording);
    els.pauseBtn.addEventListener("click", togglePause);
    els.muteBtn.addEventListener("click", toggleMute);
    els.discardBtn.addEventListener("click", () => discardTake());
    els.micTestBtn.addEventListener("click", startMicTest);
    els.downloadBtn.addEventListener("click", () => {
      state.downloaded = true;
    });

    els.qualitySelect.addEventListener("change", () => {
      if (!QUALITY[els.qualitySelect.value]) return;
      prefs.quality = els.qualitySelect.value;
      savePrefs();
      updateQualityHint();
      updateIdleMeta();
    });

    els.countdownSelect.addEventListener("change", () => {
      prefs.countdown = Number(els.countdownSelect.value) === 0 ? 0 : Number(els.countdownSelect.value);
      if (![0, 3, 5].includes(prefs.countdown)) prefs.countdown = 3;
      savePrefs();
      updateIdleMeta();
    });

    els.fpsGroup.addEventListener("click", (event) => {
      const button = event.target.closest("[data-fps]");
      if (!button || button.disabled) return;
      prefs.fps = Number(button.dataset.fps) === 60 ? 60 : 30;
      savePrefs();
      syncPrefsToUI();
    });

    els.micEnabled.addEventListener("change", () => {
      prefs.micEnabled = els.micEnabled.checked;
      if (!prefs.micEnabled) stopMicTest();
      savePrefs();
      updateMicHint();
      updateIdleMeta();
      updateControlStates();
    });

    els.micSelect.addEventListener("change", () => {
      prefs.micId = els.micSelect.value || "default";
      savePrefs();
      if (state.testStream) {
        stopMicTest();
        startMicTest();
      }
    });

    els.systemAudio.addEventListener("change", () => {
      prefs.systemAudio = els.systemAudio.checked;
      savePrefs();
      updateIdleMeta();
    });

    els.resetBtn.addEventListener("click", () => {
      prefs = { ...DEFAULTS };
      savePrefs();
      stopMicTest();
      syncPrefsToUI();
      listDevices();
      updateMicHint();
      notify("Configurações restauradas.");
    });

    els.toastClose.addEventListener("click", () => {
      els.toast.hidden = true;
    });

    document.addEventListener("keydown", (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          ["input", "select", "textarea"].includes(target.tagName.toLowerCase()))
      ) {
        return;
      }

      const key = event.key.toLowerCase();

      if (key === "escape" && state.phase === "countdown") {
        cancelCountdown();
        return;
      }
      if (key === "r") {
        event.preventDefault();
        if (state.phase === "countdown") cancelCountdown();
        else if (state.phase === "recording" || state.phase === "paused") stopRecording();
        else if (!ACTIVE_PHASES.includes(state.phase)) requestRecording();
        return;
      }
      if (key === "p") {
        event.preventDefault();
        togglePause();
        return;
      }
      if (key === "m") {
        event.preventDefault();
        toggleMute();
      }
    });

    window.addEventListener("beforeunload", (event) => {
      const active = ["countdown", "recording", "paused"].includes(state.phase);
      const unsavedTake = state.phase === "review" && state.blob && !state.downloaded;
      if (active || unsavedTake) {
        event.preventDefault();
        event.returnValue = "";
      }
    });

    window.addEventListener("pagehide", () => {
      stopMicTest();
      cleanupStreams();
      if (ACTIVE_PHASES.includes(state.phase)) setPhase("idle");
    });

    navigator.mediaDevices?.addEventListener?.("devicechange", listDevices);
  }

  /* ---------- Init ---------- */

  function init() {
    state.supported = Boolean(
      navigator.mediaDevices?.getDisplayMedia && typeof window.MediaRecorder !== "undefined"
    );

    if (!state.supported) {
      els.supportBanner.hidden = false;
    }

    loadPrefs();
    syncPrefsToUI();
    bindEvents();
    render();
    listDevices();
  }

  init();
})();

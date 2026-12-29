(() => {
  'use strict';

  /* ============================================================
     NAVIGATION
  ============================================================ */
  const railButtons = document.querySelectorAll('.rail-btn[data-view]');
  const views = document.querySelectorAll('.view');

  railButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      railButtons.forEach((b) => b.classList.remove('is-active'));
      views.forEach((v) => v.classList.remove('is-active'));
      btn.classList.add('is-active');
      document.getElementById('view-' + btn.dataset.view).classList.add('is-active');
    });
  });

  /* ============================================================
     TOAST
  ============================================================ */
  const toastEl = document.getElementById('toast');
  let toastTimer = null;
  function showToast(msg, danger = false) {
    toastEl.textContent = msg;
    toastEl.classList.toggle('is-danger', danger);
    toastEl.classList.add('is-show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('is-show'), 3200);
  }

  /* ============================================================
     INCIDENT LOG
  ============================================================ */
  const logBody = document.getElementById('logBody');
  const logCountEl = document.getElementById('logCount');
  const logEntries = [];

  function addLogEntry({ source, score, level, title, action, confidence }) {
    logEntries.unshift({ time: new Date(), source, score, level, title, action, confidence: confidence || 'medium' });
    renderLog();
  }

  function renderLog() {
    logCountEl.textContent = logEntries.length;
    if (logEntries.length === 0) {
      logBody.innerHTML = '<tr class="log-empty"><td colspan="6">No incidents recorded yet — analysis events will appear here.</td></tr>';
      return;
    }
    logBody.innerHTML = logEntries.map((e) => `
      <tr>
        <td>${e.time.toLocaleTimeString()}</td>
        <td>${escapeHtml(e.source)}</td>
        <td>${e.score}%</td>
        <td><span class="tag ${e.level}">${escapeHtml(e.title)}</span></td>
        <td><span class="tag conf-${e.confidence}">${escapeHtml(e.confidence)}</span></td>
        <td>${escapeHtml(e.action)}</td>
      </tr>
    `).join('');
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  document.getElementById('exportLogBtn').addEventListener('click', () => {
    if (logEntries.length === 0) { showToast('No incidents to export yet'); return; }
    const rows = [['Time', 'Source', 'Score', 'Verdict', 'Confidence', 'Action']]
      .concat(logEntries.map((e) => [e.time.toISOString(), e.source, e.score, e.title, e.confidence, e.action]));
    const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'voiceguard-incident-log.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  });

  /* ============================================================
     LIVE MONITOR
  ============================================================ */
  const micToggle = document.getElementById('micToggle');
  const micToggleLabel = document.getElementById('micToggleLabel');
  const micState = document.getElementById('micState');
  const engineStatus = document.getElementById('engineStatus');
  const waveCanvas = document.getElementById('waveCanvas');
  const spectroCanvas = document.getElementById('spectroCanvas');
  const gaugeFill = document.getElementById('gaugeFill');
  const gaugeNumber = document.getElementById('gaugeNumber');
  const gaugeLabel = document.getElementById('gaugeLabel');
  const verdictBanner = document.getElementById('verdictBanner');
  const verdictTitle = document.getElementById('verdictTitle');
  const verdictSub = document.getElementById('verdictSub');
  const humanProbEl = document.getElementById('humanProb');
  const aiProbEl = document.getElementById('aiProb');
  const featureList = document.getElementById('featureList');
  const liveConfidenceNote = document.getElementById('liveConfidenceNote');
  const autoBlockToggle = document.getElementById('autoBlockToggle');
  const challengeToggle = document.getElementById('challengeToggle');

  const GAUGE_CIRC = 267; // matches stroke-dasharray in CSS

  let audioCtx = null, analyser = null, micStream = null, rafId = null, tickId = null;
  let sampleHistory = { pitch: [], flatness: [], hf: [], rms: [], clarity: [] };
  let consecutiveDanger = 0;
  let wasChallengeIssued = false;
  let isListening = false;

  function setGauge(score) {
    const offset = GAUGE_CIRC - (GAUGE_CIRC * score) / 100;
    gaugeFill.style.strokeDashoffset = offset;
    const color = score >= 65 ? 'var(--signal)' : score >= 40 ? 'var(--warn)' : 'var(--danger)';
    gaugeFill.style.stroke = color;
  }

  function updateFeatureBars(features) {
    Object.entries(features).forEach(([key, val]) => {
      const li = featureList.querySelector(`li[data-key="${key}"]`);
      if (!li) return;
      const pct = Math.round(val * 100);
      li.querySelector('.f-bar i').style.width = pct + '%';
      li.querySelector('.f-bar i').style.background =
        pct >= 65 ? 'var(--signal)' : pct >= 40 ? 'var(--warn)' : 'var(--danger)';
      li.querySelector('.f-val').textContent = pct + '%';
    });
  }

  function applyVerdict(score, source, confidence) {
    const v = VG.verdictFor(score);
    gaugeNumber.textContent = score + '%';
    gaugeLabel.textContent = v.level === 'ok' ? 'authentic' : v.level === 'warn' ? 'uncertain' : 'synthetic';
    verdictBanner.className = 'verdict-banner ' + v.level;
    verdictTitle.textContent = v.title;
    verdictSub.textContent = v.sub;
    humanProbEl.textContent = score + '%';
    aiProbEl.textContent = (100 - score) + '%';
    setGauge(score);
    if (confidence) {
      liveConfidenceNote.textContent = VG.confidenceNote(confidence) + ' Five consecutive high-risk windows trigger automatic prevention.';
      liveConfidenceNote.className = 'hint confidence-' + confidence;
    }

    if (v.level === 'danger') {
      consecutiveDanger++;
      if (challengeToggle.checked && !wasChallengeIssued) {
        wasChallengeIssued = true;
        showToast('Risk crossed 40% — verification challenge issued to caller', true);
        addLogEntry({ source, score, level: v.level, title: v.title, action: 'Verification challenge issued', confidence });
      }
      if (consecutiveDanger >= 5) {
        consecutiveDanger = 0;
        if (autoBlockToggle.checked) {
          showToast('5 consecutive high-risk windows — call automatically blocked', true);
          engineStatus.className = 'rail-status is-alert';
          engineStatus.querySelector('.status-text').textContent = 'Threat blocked';
          addLogEntry({ source, score, level: v.level, title: v.title, action: 'Call auto-blocked', confidence });
          setTimeout(() => {
            if (isListening) {
              engineStatus.className = 'rail-status is-live';
              engineStatus.querySelector('.status-text').textContent = 'Monitoring live';
            }
          }, 2500);
        } else {
          addLogEntry({ source, score, level: v.level, title: v.title, action: 'Flagged (auto-block off)', confidence });
        }
      }
    } else {
      consecutiveDanger = 0;
      wasChallengeIssued = false;
    }
  }

  // ---- waveform + spectrogram drawing (rAF loop, cheap) ----
  function drawLive() {
    rafId = requestAnimationFrame(drawLive);
    if (!analyser) return;
    const wCtx = waveCanvas.getContext('2d');
    const sCtx = spectroCanvas.getContext('2d');
    const w = waveCanvas.clientWidth, h = waveCanvas.height;
    const sw = spectroCanvas.clientWidth, sh = spectroCanvas.height;
    waveCanvas.width = w; waveCanvas.height = h;
    spectroCanvas.width = sw; spectroCanvas.height = sh;

    const timeData = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(timeData);
    wCtx.clearRect(0, 0, w, h);
    wCtx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--signal').trim() || '#4FD8E8';
    wCtx.lineWidth = 1.6;
    wCtx.beginPath();
    const step = w / timeData.length;
    for (let i = 0; i < timeData.length; i++) {
      const y = (timeData[i] / 255) * h;
      i === 0 ? wCtx.moveTo(0, y) : wCtx.lineTo(i * step, y);
    }
    wCtx.stroke();

    const freqData = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(freqData);
    sCtx.clearRect(0, 0, sw, sh);
    const barCount = 64;
    const barW = sw / barCount;
    for (let i = 0; i < barCount; i++) {
      const idx = Math.floor((i / barCount) * freqData.length * 0.5); // focus on lower half, more visually active
      const val = freqData[idx] / 255;
      const barH = val * sh;
      sCtx.fillStyle = `rgba(79, 216, 232, ${0.25 + val * 0.6})`;
      sCtx.fillRect(i * barW, sh - barH, barW - 1.5, barH);
    }
  }

  // ---- analysis sampling loop ----
  function sampleTick() {
    if (!analyser) return;
    const timeBuf = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(timeBuf);
    const freqBuf = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(freqBuf);

    const pitchRes = VG.estimatePitch(timeBuf, audioCtx.sampleRate);
    sampleHistory.pitch.push(pitchRes.hz);
    sampleHistory.clarity.push(pitchRes.confidence);
    sampleHistory.rms.push(VG.rms(timeBuf));
    sampleHistory.flatness.push(VG.spectralFlatness(freqBuf));
    sampleHistory.hf.push(VG.highFreqRatio(freqBuf, audioCtx.sampleRate));
  }

  function scoreTick() {
    if (sampleHistory.rms.length === 0) return;
    const avgRms = sampleHistory.rms.reduce((a, b) => a + b, 0) / sampleHistory.rms.length;
    micState.textContent = avgRms > 0.01 ? 'Receiving audio' : 'Quiet';
    micState.className = 'pill' + (avgRms > 0.01 ? ' is-live' : '');

    if (avgRms > 0.006) {
      const result = VG.scoreWindow({
        pitchSeries: sampleHistory.pitch,
        flatnessSeries: sampleHistory.flatness,
        hfSeries: sampleHistory.hf,
        rmsSeries: sampleHistory.rms,
        claritySeries: sampleHistory.clarity
      });
      updateFeatureBars(result.features);
      applyVerdict(result.score, 'Live microphone', result.confidence);
    }
    sampleHistory = { pitch: [], flatness: [], hf: [], rms: [], clarity: [] };
  }

  async function startMic() {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      showToast('Microphone access denied or unavailable', true);
      return;
    }
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const source = audioCtx.createMediaStreamSource(micStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 4096;
    analyser.smoothingTimeConstant = 0.75;
    source.connect(analyser);

    isListening = true;
    micToggle.classList.add('is-stop');
    micToggleLabel.textContent = 'Stop listening';
    micState.textContent = 'Receiving audio';
    micState.classList.add('is-live');
    engineStatus.className = 'rail-status is-live';
    engineStatus.querySelector('.status-text').textContent = 'Monitoring live';

    drawLive();
    tickId = setInterval(() => { sampleTick(); }, 140);
    scoreTickId = setInterval(scoreTick, 1000);
  }

  let scoreTickId = null;

  function stopMic() {
    isListening = false;
    if (rafId) cancelAnimationFrame(rafId);
    if (tickId) clearInterval(tickId);
    if (scoreTickId) clearInterval(scoreTickId);
    rafId = tickId = scoreTickId = null;
    if (micStream) micStream.getTracks().forEach((t) => t.stop());
    if (audioCtx) audioCtx.close();
    audioCtx = analyser = micStream = null;
    sampleHistory = { pitch: [], flatness: [], hf: [], rms: [], clarity: [] };
    consecutiveDanger = 0;
    wasChallengeIssued = false;

    micToggle.classList.remove('is-stop');
    micToggleLabel.textContent = 'Start listening';
    micState.textContent = 'No input';
    micState.className = 'pill';
    engineStatus.className = 'rail-status';
    engineStatus.querySelector('.status-text').textContent = 'Engine idle';
    gaugeNumber.textContent = '—';
    gaugeLabel.textContent = 'awaiting audio';
    verdictBanner.className = 'verdict-banner';
    verdictTitle.textContent = 'No verdict yet';
    verdictSub.textContent = 'Start listening to begin real-time analysis.';
    humanProbEl.textContent = '—';
    aiProbEl.textContent = '—';
    liveConfidenceNote.textContent = 'Scores update roughly every second while listening. Five consecutive high-risk windows trigger automatic prevention.';
    liveConfidenceNote.className = 'hint';
    setGauge(0);
    updateFeatureBars({ pitch: 0, flatness: 0, hf: 0, cadence: 0, jitter: 0, clarity: 0 });
    const wCtx = waveCanvas.getContext('2d');
    wCtx.clearRect(0, 0, waveCanvas.width, waveCanvas.height);
    const sCtx = spectroCanvas.getContext('2d');
    sCtx.clearRect(0, 0, spectroCanvas.width, spectroCanvas.height);
  }

  micToggle.addEventListener('click', () => { isListening ? stopMic() : startMic(); });

  /* ---- simulate a spoofed sample (deterministic synthetic-like signal) ---- */
  document.getElementById('simulateAttackBtn').addEventListener('click', () => {
    // deterministic "textbook synthetic" feature set: rock-steady pitch,
    // low flatness variance, elevated high-frequency energy, flat cadence,
    // and near-perfect harmonic clarity (an unnaturally clean voice).
    const fakeResult = VG.scoreWindow({
      pitchSeries: Array(20).fill(0).map((_, i) => 148 + (i % 2 === 0 ? 0.15 : -0.15)),
      flatnessSeries: Array(20).fill(0.52),
      hfSeries: Array(20).fill(0.28),
      rmsSeries: Array(20).fill(0.09),
      claritySeries: Array(20).fill(0.96)
    });
    if (!isListening) {
      micState.textContent = 'Simulated feed';
      micState.className = 'pill is-danger';
    }
    updateFeatureBars(fakeResult.features);
    applyVerdict(fakeResult.score, 'Simulated spoof sample', fakeResult.confidence);
    showToast('Simulated spoofed-call sample injected for demo', true);
  });

  /* ============================================================
     FILE ANALYSIS
  ============================================================ */
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');
  const uploadResult = document.getElementById('uploadResult');
  const fileNameEl = document.getElementById('fileName');
  const fileMetaEl = document.getElementById('fileMeta');
  const fileWaveCanvas = document.getElementById('fileWaveCanvas');
  const segmentCanvas = document.getElementById('segmentCanvas');
  const fileGaugeFill = document.getElementById('fileGaugeFill');
  const fileGaugeNumber = document.getElementById('fileGaugeNumber');
  const fileGaugeLabel = document.getElementById('fileGaugeLabel');
  const fileVerdictBanner = document.getElementById('fileVerdictBanner');
  const fileVerdictTitle = document.getElementById('fileVerdictTitle');
  const fileVerdictSub = document.getElementById('fileVerdictSub');
  const fileHumanProbEl = document.getElementById('fileHumanProb');
  const fileAiProbEl = document.getElementById('fileAiProb');

  dropZone.addEventListener('click', () => fileInput.click());
  dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('is-drag'); });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('is-drag'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('is-drag');
    if (e.dataTransfer.files && e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]);
  });
  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files[0]) handleFile(fileInput.files[0]);
  });

  const AUDIO_EXT = /\.(mp3|wav|m4a|ogg|oga|aac|flac|opus|webm|amr)$/i;
  const VIDEO_EXT = /\.(mp4|mov|m4v|3gp|webm)$/i;

  function handleFile(file) {
    const isAudio = file.type.startsWith('audio/') || AUDIO_EXT.test(file.name);
    const isVideo = file.type.startsWith('video/') || VIDEO_EXT.test(file.name);
    if (!isAudio && !isVideo) {
      showToast('Please choose an audio or video (MP3/WAV/MP4) file', true);
      return;
    }
    fileNameEl.textContent = file.name;
    fileMetaEl.textContent = isVideo ? 'Extracting audio track…' : 'Decoding…';
    uploadResult.hidden = false;
    uploadResult.scrollIntoView({ behavior: 'smooth', block: 'start' });

    const reader = new FileReader();
    reader.onload = (evt) => {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      ctx.decodeAudioData(evt.target.result).then((audioBuffer) => {
        const kindTag = isVideo ? 'video (audio track)' : 'audio';
        fileMetaEl.textContent = `${audioBuffer.duration.toFixed(1)}s · ${audioBuffer.sampleRate} Hz · ${audioBuffer.numberOfChannels}ch · ${kindTag}`;
        drawFileWaveform(audioBuffer);
        runFileAnalysis(audioBuffer, file.name);
        ctx.close();
      }).catch(() => {
        fileMetaEl.textContent = isVideo
          ? 'Could not extract an audio track from this video'
          : 'Could not decode this file';
        showToast(
          isVideo
            ? 'This video\u2019s audio track could not be decoded — try converting it to MP3/WAV first'
            : 'This audio file could not be decoded',
          true
        );
      });
    };
    reader.onerror = () => showToast('Could not read the file', true);
    reader.readAsArrayBuffer(file);
  }

  function drawFileWaveform(audioBuffer) {
    const data = audioBuffer.getChannelData(0);
    const w = fileWaveCanvas.clientWidth, h = fileWaveCanvas.height;
    fileWaveCanvas.width = w; fileWaveCanvas.height = h;
    const ctx = fileWaveCanvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = '#4FD8E8';
    ctx.lineWidth = 1.2;
    const samplesPerPx = Math.max(1, Math.floor(data.length / w));
    ctx.beginPath();
    for (let x = 0; x < w; x++) {
      let min = 1, max = -1;
      const base = x * samplesPerPx;
      for (let i = 0; i < samplesPerPx; i++) {
        const v = data[base + i] || 0;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      const y1 = (1 - (max + 1) / 2) * h;
      const y2 = (1 - (min + 1) / 2) * h;
      ctx.moveTo(x, y1);
      ctx.lineTo(x, y2);
    }
    ctx.stroke();
  }

  function runFileAnalysis(audioBuffer, sourceName) {
    const data = audioBuffer.getChannelData(0);
    const segmentResults = VG.analyzeBuffer(data, audioBuffer.sampleRate);
    const nonSilent = segmentResults.filter((r) => r.rms > 0.004);
    const pool = nonSilent.length ? nonSilent : segmentResults;

    const scores = pool.map((r) => r.score).sort((a, b) => a - b);
    const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
    const p25 = scores[Math.floor(scores.length * 0.25)] ?? avg;
    // weight toward the worst segments — an attacker only needs part of a call to be cloned
    const overall = Math.round(avg * 0.55 + p25 * 0.45);

    // how much of the clip actually has trackable pitched voice, vs. pure
    // instrumental music, sound effects, or pauses — lets us be honest when
    // a "clip" isn't really a voice recording.
    const speechRatio = pool.reduce((a, r) => a + (r.voicedRatio || 0), 0) / pool.length;
    const lowSpeech = speechRatio < 0.12;

    const avgConfScore = pool.reduce((a, r) => a + (r.confidenceScore || 0), 0) / pool.length;
    const overallConfidence = lowSpeech ? 'low' : (avgConfScore >= 62 ? 'high' : avgConfScore >= 35 ? 'medium' : 'low');

    const v = VG.verdictFor(overall);
    fileGaugeNumber.textContent = overall + '%';
    fileGaugeLabel.textContent = v.level === 'ok' ? 'authentic' : v.level === 'warn' ? 'uncertain' : 'synthetic';
    fileVerdictBanner.className = 'verdict-banner ' + (lowSpeech ? 'warn' : v.level);
    fileVerdictTitle.textContent = lowSpeech ? 'Little clear voice detected' : v.title;
    fileVerdictSub.textContent = lowSpeech
      ? `Mostly music, instrumental, or non-speech audio — treat this score as low-confidence (${pool.length} segment${pool.length === 1 ? '' : 's'} analyzed).`
      : v.sub + ` (${pool.length} segment${pool.length === 1 ? '' : 's'} analyzed) — ${VG.confidenceNote(overallConfidence)}`;
    fileHumanProbEl.textContent = overall + '%';
    fileAiProbEl.textContent = (100 - overall) + '%';
    const offset = GAUGE_CIRC - (GAUGE_CIRC * overall) / 100;
    fileGaugeFill.style.strokeDashoffset = offset;
    fileGaugeFill.style.stroke = overall >= 65 ? 'var(--signal)' : overall >= 40 ? 'var(--warn)' : 'var(--danger)';

    drawSegments(segmentResults);
    addLogEntry({
      source: sourceName,
      score: overall,
      level: lowSpeech ? 'warn' : v.level,
      title: lowSpeech ? 'Low voice content' : v.title,
      action: lowSpeech ? 'Low-confidence (little speech)' : (v.level === 'danger' ? 'Flagged for review' : 'Passed analysis'),
      confidence: overallConfidence
    });
    if (!lowSpeech && v.level === 'danger') showToast(`"${sourceName}" flagged as likely synthetic`, true);
    else if (lowSpeech) showToast(`"${sourceName}" has little clear voice — result is low-confidence`, false);
  }

  function drawSegments(results) {
    const w = segmentCanvas.clientWidth, h = segmentCanvas.height;
    segmentCanvas.width = w; segmentCanvas.height = h;
    const ctx = segmentCanvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    if (results.length === 0) return;
    const gap = 4;
    const barW = Math.max(3, (w - gap * (results.length - 1)) / results.length);
    results.forEach((r, i) => {
      const barH = (1 - r.score / 100) * (h - 18);
      const x = i * (barW + gap);
      const y = h - barH - 14;
      ctx.fillStyle = r.score >= 65 ? '#4FD8E8' : r.score >= 40 ? '#F5A623' : '#E5484D';
      ctx.fillRect(x, y, barW, barH);
      ctx.fillStyle = 'rgba(174,183,204,0.55)';
      ctx.font = '9px IBM Plex Mono, monospace';
      if (results.length <= 30) ctx.fillText(i + 1, x, h - 3);
    });
  }

  /* ---- initial paint ---- */
  setGauge(0);
  document.getElementById('fileGaugeFill') && (document.getElementById('fileGaugeFill').style.strokeDashoffset = GAUGE_CIRC);
})();

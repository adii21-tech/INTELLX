/**
 * VoiceGuard detection engine (v2)
 * ----------------------------------------------------------------
 * This is a browser-only HEURISTIC demo, not a trained classifier.
 * It combines six hand-built acoustic indicators that the research
 * literature associates with synthetic / cloned speech, blends them
 * into a single 0-100 "authenticity" score, AND reports a separate
 * confidence level for that score — because a heuristic system that
 * is honest about its uncertainty is more trustworthy than one that
 * always sounds sure of itself. See "How Detection Works" in the app.
 * ----------------------------------------------------------------
 */

const VG = (() => {

  /* ---------------- small FFT (radix-2, power-of-two only) ---------------- */
  function fftMagnitude(real) {
    const n = real.length;
    let size = 1;
    while (size < n) size <<= 1;
    const re = new Float32Array(size);
    const im = new Float32Array(size);
    re.set(real);
    for (let i = 0; i < n; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
      re[i] *= w;
    }
    for (let i = 1, j = 0; i < size; i++) {
      let bit = size >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= size; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      const wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < size; i += len) {
        let curWr = 1, curWi = 0;
        for (let k = 0; k < len / 2; k++) {
          const uRe = re[i + k], uIm = im[i + k];
          const vRe = re[i + k + len / 2] * curWr - im[i + k + len / 2] * curWi;
          const vIm = re[i + k + len / 2] * curWi + im[i + k + len / 2] * curWr;
          re[i + k] = uRe + vRe; im[i + k] = uIm + vIm;
          re[i + k + len / 2] = uRe - vRe; im[i + k + len / 2] = uIm - vIm;
          const nWr = curWr * wr - curWi * wi;
          const nWi = curWr * wi + curWi * wr;
          curWr = nWr; curWi = nWi;
        }
      }
    }
    const mags = new Float32Array(size / 2);
    for (let i = 0; i < size / 2; i++) mags[i] = Math.sqrt(re[i] * re[i] + im[i] * im[i]);
    return mags;
  }

  /* ---------------- feature primitives ---------------- */

  function rms(buf) {
    let s = 0;
    for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    return Math.sqrt(s / buf.length);
  }

  function zeroCrossingRate(buf) {
    let c = 0;
    for (let i = 1; i < buf.length; i++) {
      if ((buf[i - 1] >= 0) !== (buf[i] >= 0)) c++;
    }
    return c / buf.length;
  }

  /**
   * Pitch estimator (v2): Hann-windowed + center-clipped normalized
   * autocorrelation with first-strong-peak preference, to cut down on
   * octave errors versus a naive global-maximum search. Returns both
   * the estimated fundamental frequency AND a confidence (0-1, how
   * periodic the signal looks) so callers can use the confidence as
   * its own signal (a rough harmonic-clarity / HNR proxy) rather than
   * throwing it away.
   */
  function estimatePitch(rawBuf, sampleRate) {
    const minHz = 70, maxHz = 400;
    const n = rawBuf.length;
    if (rms(rawBuf) < 0.008) return { hz: 0, confidence: 0 };

    // Hann window to reduce edge artifacts in the autocorrelation
    const buf = new Float32Array(n);
    let maxAbs = 1e-9;
    for (let i = 0; i < n; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
      buf[i] = rawBuf[i] * w;
      if (Math.abs(buf[i]) > maxAbs) maxAbs = Math.abs(buf[i]);
    }
    // center-clipping: suppresses formant structure so the fundamental
    // dominates the autocorrelation instead of a lower/upper harmonic
    const clipT = maxAbs * 0.68;
    const clipped = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const v = buf[i];
      clipped[i] = v > clipT ? v - clipT : (v < -clipT ? v + clipT : 0);
    }

    const maxLag = Math.min(Math.floor(sampleRate / minHz), n - 1);
    const minLag = Math.floor(sampleRate / maxHz);
    let energy = 0;
    for (let i = 0; i < n; i++) energy += clipped[i] * clipped[i];
    if (energy <= 1e-9) return { hz: 0, confidence: 0 };

    const corr = new Float32Array(maxLag + 1);
    for (let lag = minLag; lag <= maxLag; lag++) {
      let sum = 0;
      for (let i = 0; i < n - lag; i++) sum += clipped[i] * clipped[i + lag];
      corr[lag] = sum / energy; // normalized, ~0..1
    }

    // find local maxima in the normalized correlation curve
    let globalBestLag = -1, globalBestVal = 0;
    let firstStrongLag = -1, firstStrongVal = 0;
    for (let lag = minLag + 1; lag < maxLag; lag++) {
      const v = corr[lag];
      const isPeak = v > corr[lag - 1] && v >= corr[lag + 1];
      if (v > globalBestVal) { globalBestVal = v; globalBestLag = lag; }
      if (isPeak && v > 0.68 && firstStrongLag === -1) { firstStrongLag = lag; firstStrongVal = v; }
    }
    // prefer the first strong, clearly-periodic peak (usually the true
    // fundamental) over a later, taller peak that is often a subharmonic
    const bestLag = firstStrongLag !== -1 ? firstStrongLag : globalBestLag;
    const bestVal = firstStrongLag !== -1 ? firstStrongVal : globalBestVal;

    if (bestLag <= 0 || bestVal < 0.28) return { hz: 0, confidence: Math.max(0, bestVal) };
    return { hz: sampleRate / bestLag, confidence: Math.min(1, bestVal) };
  }

  function spectralFlatness(mags) {
    const start = 1, end = mags.length - 1;
    let logSum = 0, sum = 0, count = 0;
    for (let i = start; i < end; i++) {
      const v = Math.max(mags[i], 1e-8);
      logSum += Math.log(v);
      sum += v;
      count++;
    }
    if (count === 0 || sum === 0) return 0;
    const gm = Math.exp(logSum / count);
    const am = sum / count;
    return gm / am;
  }

  function highFreqRatio(mags, sampleRate) {
    const nyquist = sampleRate / 2;
    const cutoffBin = Math.floor((6000 / nyquist) * mags.length);
    let hi = 0, total = 0;
    for (let i = 1; i < mags.length; i++) {
      total += mags[i];
      if (i >= cutoffBin) hi += mags[i];
    }
    return total > 0 ? hi / total : 0;
  }

  /* ---------------- score combination ---------------- */

  const clamp01 = (x) => Math.max(0, Math.min(1, x));
  const mean = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const stdev = (arr, m) => (arr.length ? Math.sqrt(mean(arr.map((v) => (v - m) ** 2))) : 0);

  // Harmonic clarity: how "textbook periodic" the voiced frames sound.
  // Natural speech through a normal mic sits in a broad mid-band —
  // some breathiness/noise is expected. Unusually low clarity (buried
  // in noise) is ambiguous rather than damning; unusually high clarity
  // (near-perfect periodicity with almost no noise floor) is a mild
  // synthetic tell for many vocoders.
  function clarityHumanness(avgConfidence) {
    if (avgConfidence <= 0) return 0.5; // no usable voiced data
    if (avgConfidence < 0.3) return 0.35 + avgConfidence * 0.5;
    if (avgConfidence <= 0.82) return 0.85;
    return clamp01(0.85 - (avgConfidence - 0.82) * 3.2);
  }

  /**
   * Combine raw indicators into a 0-100 authenticity score, a per
   * feature humanness breakdown for the UI bars, AND a "confidence"
   * label describing how much reliable evidence backed the score
   * (separate from the harmonic-clarity acoustic feature above).
   */
  function scoreWindow({ pitchSeries = [], flatnessSeries = [], hfSeries = [], rmsSeries = [], claritySeries = [] }) {
    const voicedPitch = pitchSeries.filter((p) => p > 0);
    const voicedClarity = claritySeries.filter((c) => c > 0);

    let pitchHuman = 0.55;
    if (voicedPitch.length >= 3) {
      const m = mean(voicedPitch);
      const cv = m > 0 ? stdev(voicedPitch, m) / m : 0;
      if (cv < 0.008) pitchHuman = 0.12;
      else if (cv <= 0.14) pitchHuman = 0.9;
      else pitchHuman = clamp01(0.9 - (cv - 0.14) * 2.2);
    }

    let flatHuman = 0.55;
    if (flatnessSeries.length) {
      const avg = mean(flatnessSeries);
      flatHuman = clamp01(1 - (avg - 0.15) / 0.5);
    }

    let hfHuman = 0.6;
    if (hfSeries.length) {
      const avg = mean(hfSeries);
      hfHuman = clamp01(1 - (avg - 0.05) / 0.35);
    }

    let cadenceHuman = 0.55;
    if (rmsSeries.length >= 3) {
      const m = mean(rmsSeries);
      const cv = m > 0 ? stdev(rmsSeries, m) / m : 0;
      cadenceHuman = cv < 0.05 ? 0.2 : clamp01(0.35 + cv * 1.4);
    }

    let jitterHuman = 0.55;
    if (rmsSeries.length >= 4) {
      let deltaSum = 0;
      for (let i = 1; i < rmsSeries.length; i++) deltaSum += Math.abs(rmsSeries[i] - rmsSeries[i - 1]);
      const meanRms = mean(rmsSeries) || 1e-6;
      const jitterIdx = deltaSum / (rmsSeries.length - 1) / meanRms;
      jitterHuman = jitterIdx < 0.03 ? 0.15 : clamp01(0.25 + jitterIdx * 3.5);
    }

    const clarityHuman = clarityHumanness(mean(voicedClarity));

    const weights = { pitch: 0.224, flatness: 0.189, hf: 0.172, cadence: 0.138, jitter: 0.138, clarity: 0.14 };
    const humanness =
      pitchHuman * weights.pitch +
      flatHuman * weights.flatness +
      hfHuman * weights.hf +
      cadenceHuman * weights.cadence +
      jitterHuman * weights.jitter +
      clarityHuman * weights.clarity;

    // -- confidence: how much reliable evidence this score rests on.
    // Short windows, mostly-unvoiced/quiet audio, or wildly disagreeing
    // features all mean "trust this less", regardless of what the
    // score itself says.
    const voicedRatio = pitchSeries.length ? voicedPitch.length / pitchSeries.length : 0;
    const featureVals = [pitchHuman, flatHuman, hfHuman, cadenceHuman, jitterHuman, clarityHuman];
    const agreement = 1 - clamp01(stdev(featureVals, mean(featureVals)) * 2.2); // 1 = features agree, 0 = they conflict
    const sampleAdequacy = clamp01(rmsSeries.length / 6); // fewer than ~6 sub-windows = thin evidence
    const confidenceScore = clamp01(voicedRatio * 0.5 + agreement * 0.3 + sampleAdequacy * 0.2);
    const confidence = confidenceScore >= 0.62 ? 'high' : confidenceScore >= 0.35 ? 'medium' : 'low';

    return {
      score: Math.round(clamp01(humanness) * 100),
      confidence,
      confidenceScore: Math.round(confidenceScore * 100),
      features: {
        pitch: pitchHuman,
        flatness: flatHuman,
        hf: hfHuman,
        cadence: cadenceHuman,
        jitter: jitterHuman,
        clarity: clarityHuman
      }
    };
  }

  function verdictFor(score) {
    if (score >= 65) return { level: 'ok', title: 'Likely authentic', sub: 'Natural voice characteristics detected.' };
    if (score >= 40) return { level: 'warn', title: 'Uncertain — stay alert', sub: 'Some artifacts detected; recommend caller verification.' };
    return { level: 'danger', title: 'Likely synthetic voice', sub: 'Strong indicators of AI voice cloning detected.' };
  }

  function confidenceNote(confidence) {
    if (confidence === 'high') return 'Confidence: high — plenty of clear voiced audio to work with.';
    if (confidence === 'medium') return 'Confidence: medium — treat this as a strong hint, not a certainty.';
    return 'Confidence: low — too little clear speech to judge reliably; verify by other means.';
  }

  /* ---------------- offline (file) analysis ---------------- */

  function analyzeBuffer(channelData, sampleRate, onSegment) {
    const segLen = sampleRate; // ~1s segments
    const subWin = 4096;       // wider window = more robust pitch tracking
    const hop = 4096;          // non-overlapping keeps this responsive on longer clips
    const MAX_SEGMENTS = 90;   // cap analysis to the first ~90s for a snappy in-browser demo
    const totalSegments = Math.min(MAX_SEGMENTS, Math.max(1, Math.ceil(channelData.length / segLen)));
    const results = [];

    for (let s = 0; s < totalSegments; s++) {
      const start = s * segLen;
      const end = Math.min(start + segLen, channelData.length);
      const seg = channelData.subarray(start, end);
      if (seg.length < 512) continue;

      const pitchSeries = [], flatnessSeries = [], hfSeries = [], rmsSeries = [], claritySeries = [];
      for (let i = 0; i + subWin <= seg.length; i += hop) {
        const sub = seg.subarray(i, i + subWin);
        const pitchRes = estimatePitch(sub, sampleRate);
        pitchSeries.push(pitchRes.hz);
        claritySeries.push(pitchRes.confidence);
        const mags = fftMagnitude(sub);
        flatnessSeries.push(spectralFlatness(mags));
        hfSeries.push(highFreqRatio(mags, sampleRate));
        rmsSeries.push(rms(sub));
      }
      if (rmsSeries.length === 0) {
        // clip shorter than one sub-window — fall back to whatever we have
        const usable = seg.length >= 512 ? seg : seg;
        rmsSeries.push(rms(usable));
        const pitchRes = estimatePitch(usable, sampleRate);
        pitchSeries.push(pitchRes.hz);
        claritySeries.push(pitchRes.confidence);
        const mags = fftMagnitude(usable);
        flatnessSeries.push(spectralFlatness(mags));
        hfSeries.push(highFreqRatio(mags, sampleRate));
      }

      const result = scoreWindow({ pitchSeries, flatnessSeries, hfSeries, rmsSeries, claritySeries });
      result.rms = rms(seg);
      const voicedCount = pitchSeries.filter((p) => p > 0).length;
      result.voicedRatio = pitchSeries.length ? voicedCount / pitchSeries.length : 0;
      results.push(result);
      if (onSegment) onSegment(result, s, totalSegments);
    }
    return results;
  }

  return {
    fftMagnitude, rms, zeroCrossingRate, estimatePitch,
    spectralFlatness, highFreqRatio, scoreWindow, verdictFor, confidenceNote, analyzeBuffer
  };
})();

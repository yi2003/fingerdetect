/* global Holistic, Camera */
(function () {
  const video = document.getElementById('video');
  const canvas = document.getElementById('overlay');
  const ctx = canvas.getContext('2d');
  const alertEl = document.getElementById('alert');
  const alertTextEl = document.querySelector('.alert-text');
  const statusEl = document.getElementById('status');
  const toggleBtn = document.getElementById('toggle');

  let running = false;
  let videoStream = null;
  let alertActive = false;
  let alertCounter = 0;
  let latestResults = null;
  let audioCtx = null;
  let lastBeepAtMs = 0;
  const beepIntervalMs = 600;
  let currentAlertMessage = 'ALERT';

  const touchThreshold = 30; // pixels in canvas space (nose)
  const mouthThreshold = 30; // pixels in canvas space (mouth)

  function setCanvasSize() {
    const rect = video.getBoundingClientRect();
    canvas.width = rect.width * devicePixelRatio;
    canvas.height = rect.height * devicePixelRatio;
    ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  }

  function showAlert(show, message) {
    alertEl.classList.toggle('hidden', !show);
    if (show && message && alertTextEl) alertTextEl.textContent = message;
  }

  function drawCircle([x, y], r, color) {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  }

  function drawText(text, x, y, color) {
    ctx.font = '14px ui-sans-serif, system-ui, -apple-system';
    ctx.fillStyle = color;
    ctx.fillText(text, x, y);
  }

  function toCanvasCoords(normX, normY) {
    const w = canvas.width / devicePixelRatio;
    const h = canvas.height / devicePixelRatio;
    return [normX * w, normY * h];
  }

  let holistic = null;

  async function initModels() {
    return new Promise((resolve, reject) => {
      try {
        holistic = new Holistic({
          locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/holistic@0.5/${file}`,
        });
        holistic.setOptions({
          modelComplexity: 1,
          smoothLandmarks: true,
          refineFaceLandmarks: false,
          enableSegmentation: false,
          minDetectionConfidence: 0.5,
          minTrackingConfidence: 0.5,
        });
        holistic.onResults(onResults);
        resolve();
      } catch (e) { reject(e); }
    });
  }

  async function startCamera() {
    videoStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' }, audio: false });
    video.srcObject = videoStream;
    await video.play();
    setCanvasSize();
  }

  async function initAudio() {
    if (!audioCtx) {
      const Ctor = window.AudioContext || window.webkitAudioContext;
      if (Ctor) audioCtx = new Ctor();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      try { await audioCtx.resume(); } catch (_) {}
    }
  }

  function createDistortionCurve(amount) {
    const k = typeof amount === 'number' ? amount : 50;
    const n = 44100;
    const curve = new Float32Array(n);
    const deg = Math.PI / 180;
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / n - 1;
      curve[i] = ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
    }
    return curve;
  }

  function playBeep(durationMs = 120, frequencyHz = 1200, volume = 0.35) {
    if (!audioCtx) return;
    try {
      const now = audioCtx.currentTime;
      const oscillator = audioCtx.createOscillator();
      const shaper = audioCtx.createWaveShaper();
      const gain = audioCtx.createGain();
      oscillator.type = 'square';
      shaper.curve = createDistortionCurve(600);
      shaper.oversample = '4x';

      // Triple-burst: 120ms on, 60ms off, ascending frequency for urgency
      const burstOnS = 0.12;
      const burstOffS = 0.06;
      const pulses = 3;
      let t = now;
      for (let i = 0; i < pulses; i++) {
        const f = frequencyHz + i * 250;
        oscillator.frequency.setValueAtTime(f, t);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(volume, t + 0.01);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + burstOnS);
        t += burstOnS + burstOffS;
      }

      oscillator.connect(shaper);
      shaper.connect(gain);
      gain.connect(audioCtx.destination);
      oscillator.start(now);
      oscillator.stop(t + 0.02);
    } catch (_) {}
  }

  function calculateDistance(p1, p2) {
    const dx = p2[0] - p1[0];
    const dy = p2[1] - p1[1];
    return Math.sqrt(dx * dx + dy * dy);
  }

  function drawConnections(landmarks, connections, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    for (const [i, j] of connections) {
      const a = toCanvasCoords(landmarks[i].x, landmarks[i].y);
      const b = toCanvasCoords(landmarks[j].x, landmarks[j].y);
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
    }
  }

  const HAND_CONNECTIONS = [
    [0,1],[1,2],[2,3],[3,4],
    [0,5],[5,6],[6,7],[7,8],
    [5,9],[9,10],[10,11],[11,12],
    [9,13],[13,14],[14,15],[15,16],
    [13,17],[0,17],[17,18],[18,19],[19,20]
  ];

  const POSE_NOSE_INDEX = 0; // 0 is nose in pose landmarks
  const MOUTH_LEFT_INDEX = 9;
  const MOUTH_RIGHT_INDEX = 10;
  const INDEX_TIP = 8;
  const WRIST = 0;

  async function processFrame() {
    if (!running) return;
    if (video.readyState >= 2) {
      try { await holistic.send({ image: video }); } catch (err) { console.error(err); statusEl.textContent = 'Error'; }
    }
  }

  function onResults(results) {
    latestResults = results;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    let nosePosition = null;
    let mouthCenter = null;
    let leftIndexPosition = null;
    let rightIndexPosition = null;

    if (results.poseLandmarks) {
      const noseLm = results.poseLandmarks[POSE_NOSE_INDEX];
      if (noseLm) {
        nosePosition = toCanvasCoords(noseLm.x, noseLm.y);
        drawCircle(nosePosition, 6, '#22c55e');
      }
      const ml = results.poseLandmarks[MOUTH_LEFT_INDEX];
      const mr = results.poseLandmarks[MOUTH_RIGHT_INDEX];
      if (ml && mr) {
        const cx = (ml.x + mr.x) / 2;
        const cy = (ml.y + mr.y) / 2;
        mouthCenter = toCanvasCoords(cx, cy);
        drawCircle(mouthCenter, 5, '#f59e0b');
      }
    }

    const handsLm = [results.leftHandLandmarks, results.rightHandLandmarks].filter(Boolean);
    if (handsLm.length) {
      for (const lm of handsLm) {
        drawConnections(lm, HAND_CONNECTIONS, 'rgba(147, 197, 253, 0.9)');
        const indexTip = lm[INDEX_TIP];
        const wrist = lm[WRIST];
        if (indexTip && wrist) {
          const indexPos = toCanvasCoords(indexTip.x, indexTip.y);
          const wristIsLeft = wrist.x < 0.5;
          if (wristIsLeft) {
            leftIndexPosition = indexPos;
            drawCircle(indexPos, 5, '#3b82f6');
          } else {
            rightIndexPosition = indexPos;
            drawCircle(indexPos, 5, '#ef4444');
          }
        }
      }
    }

    let fingerTouchingNose = false;
    let fingerTouchingMouth = false;
    if (nosePosition) {
      if (leftIndexPosition) {
        const d = calculateDistance(nosePosition, leftIndexPosition);
        drawText(`L: ${Math.round(d)}`, leftIndexPosition[0] + 12, leftIndexPosition[1], '#fde68a');
        if (d < touchThreshold) fingerTouchingNose = true;
      }
      if (rightIndexPosition) {
        const d = calculateDistance(nosePosition, rightIndexPosition);
        drawText(`R: ${Math.round(d)}`, rightIndexPosition[0] + 12, rightIndexPosition[1], '#fde68a');
        if (d < touchThreshold) fingerTouchingNose = true;
      }
    }
    if (mouthCenter) {
      if (leftIndexPosition) {
        const d = calculateDistance(mouthCenter, leftIndexPosition);
        drawText(`ML: ${Math.round(d)}`, leftIndexPosition[0] + 12, leftIndexPosition[1] + 16, '#fcd34d');
        if (d < mouthThreshold) fingerTouchingMouth = true;
      }
      if (rightIndexPosition) {
        const d = calculateDistance(mouthCenter, rightIndexPosition);
        drawText(`MR: ${Math.round(d)}`, rightIndexPosition[0] + 12, rightIndexPosition[1] + 16, '#fcd34d');
        if (d < mouthThreshold) fingerTouchingMouth = true;
      }
    }

    const nowMs = performance.now();
    const shouldAlert = fingerTouchingNose || fingerTouchingMouth;
    if (shouldAlert) {
      if (!alertActive) {
        alertActive = true;
        alertCounter = 20;
        currentAlertMessage = fingerTouchingMouth ? 'ALERT: Finger touching mouth!' : 'ALERT: Finger touching nose!';
        playBeep();
        lastBeepAtMs = nowMs;
      } else {
        alertCounter = 20;
        if (nowMs - lastBeepAtMs >= beepIntervalMs) {
          playBeep();
          lastBeepAtMs = nowMs;
        }
        if (fingerTouchingMouth) currentAlertMessage = 'ALERT: Finger touching mouth!';
        else if (fingerTouchingNose) currentAlertMessage = 'ALERT: Finger touching nose!';
      }
    } else if (alertCounter > 0) {
      alertCounter -= 1;
    } else {
      alertActive = false;
    }

    showAlert(alertActive, currentAlertMessage);

    if (running) requestAnimationFrame(processFrame);
  }

  async function start() {
    if (running) return;
    statusEl.textContent = 'Starting...';
    await startCamera();
    await initAudio();
    await initModels();
    running = true;
    toggleBtn.textContent = 'Stop';
    statusEl.textContent = 'Running';
    requestAnimationFrame(processFrame);
  }

  function stop() {
    running = false;
    toggleBtn.textContent = 'Start';
    statusEl.textContent = 'Stopped';
    if (videoStream) {
      for (const track of videoStream.getTracks()) track.stop();
      videoStream = null;
    }
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    showAlert(false);
    alertActive = false;
    alertCounter = 0;
  }

  toggleBtn.addEventListener('click', () => (running ? stop() : start()));
  window.addEventListener('resize', setCanvasSize);
  window.addEventListener('keydown', (e) => { if (e.key.toLowerCase() === 'q') stop(); });
})();



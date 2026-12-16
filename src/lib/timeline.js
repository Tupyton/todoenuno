// Timeline under a video or audio preview: frames of the video along a bar and handles to pick the
// part to use, like the trim bar of a phone's gallery. It reads and writes the tool's own time fields,
// so typing a time moves the handles and dragging a handle fills in the field.
import { clamp, h } from '../ui.js';

const FRAMES = 10;
const STEP = 0.1; // seconds per arrow key press (Shift: 1 s)

/** "1:05.3" or "1:02:05.3" from seconds. Fields accept it as they are (see time() in tools/media.js). */
export function formatTime(seconds) {
  const tenths = Math.round(seconds * 10);
  const s = (tenths % 600) / 10;
  const m = Math.floor(tenths / 600) % 60;
  const hours = Math.floor(tenths / 36000);
  const ss = s.toFixed(1).padStart(4, '0');
  return hours ? `${hours}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Seconds from "90", "1:30" or "1:02:30.5"; null when empty or not a time. */
export function parseTime(text) {
  const t = String(text ?? '').trim();
  if (!/^(\d+:){0,2}\d+(\.\d+)?$/.test(t)) return null;
  return t.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

/** Draws FRAMES frames of the video into `strip`, one after another, from a second copy of it. */
function drawFrames(src, strip, duration) {
  const video = h('video', { src, muted: true, preload: 'auto', playsInline: true });
  const canvases = Array.from({ length: FRAMES }, () => h('canvas', { width: 160, height: 90 }));
  strip.append(...canvases);
  let i = 0;
  const next = () => {
    if (i >= FRAMES || !strip.isConnected) return video.removeAttribute('src');
    video.currentTime = Math.min(duration - 0.05, (duration * (i + 0.5)) / FRAMES);
  };
  video.addEventListener('loadeddata', next, { once: true });
  video.addEventListener('seeked', () => {
    const canvas = canvases[i++];
    if (canvas && video.videoWidth) {
      canvas.height = Math.round((canvas.width * video.videoHeight) / video.videoWidth) || 90;
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    }
    next();
  });
  // A copy the browser cannot seek in leaves the bar plain, which still works.
  video.addEventListener('error', () => video.removeAttribute('src'));
}

/**
 * `media`: the preview's <video> or <audio>. `inputs`: { start, end } for a part, { start, length }
 * for a start and a duration in seconds, or { at } for a single instant. Returns the element.
 */
export function timeline(media, inputs) {
  const point = !!inputs.at;
  const startInput = inputs.at || inputs.start;
  const endInput = inputs.end || inputs.length;
  let duration = 0;
  let start = 0;
  let end = 0;
  let writing = false;

  const strip = h('div', { class: 'tl-strip' });
  const shadeL = h('div', { class: 'tl-shade' });
  const shadeR = h('div', { class: 'tl-shade' });
  const box = h('div', { class: 'tl-box' });
  const head = h('div', { class: 'tl-head' });
  const handle = (label) => h('div', { class: 'tl-handle', role: 'slider', tabindex: 0, 'aria-label': label });
  const left = handle(point ? 'Instante' : 'Inicio');
  const right = !point && handle('Fin');
  const track = h('div', { class: point ? 'tl-track point' : 'tl-track' }, strip, shadeL, shadeR, box, head, left, right);
  const playBtn = h('button', { type: 'button', class: 'icon tl-play', title: 'Reproducir', 'aria-label': 'Reproducir' }, '▶');
  const info = h('div', { class: 'tl-info' });
  const el = h('div', { class: 'timeline', hidden: true }, h('div', { class: 'tl-row' }, playBtn, track), info);

  const pct = (t) => `${(duration ? (t / duration) * 100 : 0).toFixed(3)}%`;

  function draw() {
    left.style.left = pct(start);
    left.setAttribute('aria-valuenow', start.toFixed(1));
    left.setAttribute('aria-valuetext', formatTime(start));
    if (point) {
      info.textContent = formatTime(start);
      return;
    }
    right.style.left = pct(end);
    right.setAttribute('aria-valuenow', end.toFixed(1));
    right.setAttribute('aria-valuetext', formatTime(end));
    box.style.left = shadeL.style.width = pct(start);
    box.style.right = shadeR.style.width = `calc(100% - ${pct(end)})`;
    info.replaceChildren(
      h('span', {}, formatTime(start)),
      h('strong', {}, `Duración ${formatTime(end - start)}`),
      h('span', {}, formatTime(end)),
    );
  }

  function drawHead() {
    head.style.left = pct(media.currentTime);
  }

  function write(input, value) {
    writing = true;
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    writing = false;
  }

  /** Puts the handles where the fields say: empty means the start or the end of the file. */
  function read() {
    // The fields outlive this bar when another file is chosen: the old bar stops listening to them.
    if (!el.isConnected) {
      for (const input of fields) input.removeEventListener('input', read);
      return;
    }
    if (writing || !duration) return;
    start = clamp(parseTime(startInput.value) ?? 0, 0, duration);
    if (inputs.length) end = clamp(start + (Number(endInput.value) || 0), start, duration);
    else if (endInput) end = clamp(parseTime(endInput.value) ?? duration, start, duration);
    draw();
  }

  /** Moves one handle to `t` and fills in its field. `which`: 'start' or 'end'. */
  function set(which, t) {
    t = Math.round(clamp(t, 0, duration) * 10) / 10;
    if (which === 'start') {
      start = point ? t : Math.min(t, end - STEP);
      start = Math.max(0, start);
      write(startInput, formatTime(start));
      if (inputs.length) write(endInput, String(Math.round((end - start) * 10) / 10));
    } else {
      end = Math.max(t, start + STEP);
      end = Math.min(end, duration);
      if (inputs.length) write(endInput, String(Math.round((end - start) * 10) / 10));
      else write(endInput, end >= duration - 0.05 ? '' : formatTime(end));
    }
    draw();
  }

  const timeAt = (clientX) => {
    const r = track.getBoundingClientRect();
    return clamp((clientX - r.left) / r.width, 0, 1) * duration;
  };

  /** Dragging a handle pauses and shows the frame under it. */
  function drag(handleEl, which) {
    handleEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handleEl.setPointerCapture(e.pointerId);
      handleEl.focus();
      media.pause();
      el.classList.add('dragging');
      const move = (ev) => {
        set(which, timeAt(ev.clientX));
        media.currentTime = which === 'start' ? start : end;
      };
      const up = () => {
        el.classList.remove('dragging');
        handleEl.removeEventListener('pointermove', move);
        handleEl.removeEventListener('pointerup', up);
        handleEl.removeEventListener('pointercancel', up);
        if (which === 'end' && !point) media.currentTime = start;
      };
      handleEl.addEventListener('pointermove', move);
      handleEl.addEventListener('pointerup', up);
      handleEl.addEventListener('pointercancel', up);
    });
    handleEl.addEventListener('keydown', (e) => {
      const delta = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
      if (!delta) return;
      e.preventDefault();
      set(which, (which === 'start' ? start : end) + delta * (e.shiftKey ? 1 : STEP));
      media.currentTime = which === 'start' ? start : end;
    });
  }
  drag(left, 'start');
  if (right) drag(right, 'end');

  // A click on the bar moves the playhead there; for a single instant, it also picks it.
  track.addEventListener('pointerdown', (e) => {
    const t = timeAt(e.clientX);
    if (point) set('start', t);
    media.currentTime = point ? start : clamp(t, start, end);
    drawHead();
  });

  playBtn.addEventListener('click', () => {
    if (!media.paused) return media.pause();
    if (!point && (media.currentTime < start || media.currentTime >= end - 0.05)) media.currentTime = start;
    media.play().catch(() => {});
  });

  // Playback stays inside the chosen part and starts over at its end, so it can be watched as it will be.
  let frame = 0;
  const tick = () => {
    if (!point && !media.paused && media.currentTime >= end) {
      media.currentTime = start;
    }
    drawHead();
    frame = media.paused || !el.isConnected ? 0 : requestAnimationFrame(tick);
  };
  media.addEventListener('play', () => {
    if (!point && (media.currentTime < start || media.currentTime >= end - 0.05)) media.currentTime = start;
    playBtn.textContent = '❚❚';
    playBtn.title = playBtn.ariaLabel = 'Pausar';
    if (!frame) frame = requestAnimationFrame(tick);
  });
  media.addEventListener('pause', () => {
    playBtn.textContent = '▶';
    playBtn.title = playBtn.ariaLabel = 'Reproducir';
  });
  media.addEventListener('seeked', drawHead);
  // Animation frames stop while the page is in the background; this keeps the loop going there too.
  media.addEventListener('timeupdate', () => {
    if (!point && !media.paused && media.currentTime >= end) media.currentTime = start;
  });

  media.addEventListener('loadedmetadata', () => {
    // Recordings without a known length (some WebM) cannot be placed on a bar: the fields still work.
    if (!Number.isFinite(media.duration) || media.duration <= 0) return;
    duration = media.duration;
    el.hidden = false;
    read();
    drawHead();
    if (media.tagName === 'VIDEO') drawFrames(media.currentSrc || media.src, strip, duration);
  });

  const fields = [startInput, endInput].filter(Boolean);
  for (const input of fields) input.addEventListener('input', read);
  return el;
}

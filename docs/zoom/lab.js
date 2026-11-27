const purple = ["#5942b1", "#745aca", "#48318b", "#8467c9"];
const ink = "#262031",
  erased = "#d85a3e",
  paper = "#fffdf7";
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const mix = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * (3 - 2 * t);
const encoder = new Uint8Array(0); // empty damage state has no URL payload

export async function mountLab(onChange) {
  const t = await (await fetch(new URL("trace.json", import.meta.url))).json();
  const $ = (id) => document.getElementById(id),
    canvas = $("figure"),
    ctx = canvas.getContext("2d"),
    n = t.size;
  const bits = t.rows.join("").split("").map(Number),
    at = new Map(t.bits.map((pos, i) => [pos, i]));
  const byteIndex = [],
    counts = t.blocks.map(() => 0);
  t.bytes.forEach((byte, i) => (byteIndex[i] = counts[byte.block]++));
  const hits = new Set();
  let damaged = [],
    decoded = "",
    target = 0,
    depth = 0,
    step = -1,
    frame = 0,
    intro = 0,
    brush = null,
    dragLast = null,
    stamp = 0;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const off = document.createElement("canvas"),
    scale = 5;
  off.width = off.height = (n + 8) * scale;
  const scan = off.getContext("2d", { willReadFrequently: true });
  const copy = [
    [
      "Can you break",
      "a QR code?",
      "Scratch the squares. See if the code still scans. Then follow the damaged bits into the algorithm that brings them back.",
      "Add a scratch",
      "QR symbol",
    ],
    [
      "One scratch.",
      "Four blocks.",
      "The encoder deals out bytes from four blocks in turn. Watch the very same squares unfold. A scratch on the symbol can land in several different blocks.",
      "Inspect the busiest block",
      "Interleaved bytes",
    ],
    [
      "Where does the",
      "backup live?",
      "Each block carries 15 data bytes and 28 check bytes. Those checks let a decoder correct up to 14 unknown byte errors in that block, once it has located and sampled the symbol.",
      "Open the algorithm",
      "One error-correction block",
    ],
    [
      "Meet the",
      "remainder.",
      "These are the encoder lines that calculate a block’s check bytes. Each data byte updates a running polynomial remainder; the final remainder travels alongside the message.",
      "Back to the symbol",
      "Pinned source",
    ],
  ];
  function decode() {
    scan.fillStyle = "#fff";
    scan.fillRect(0, 0, off.width, off.height);
    scan.fillStyle = "#000";
    bits.forEach((v, i) => {
      if (v && !hits.has(i))
        scan.fillRect(
          ((i % n) + 4) * scale,
          (Math.floor(i / n) + 4) * scale,
          scale,
          scale,
        );
    });
    const im = scan.getImageData(0, 0, off.width, off.height);
    const result = globalThis.jsQR(im.data, im.width, im.height, {
      inversionAttempts: "dontInvert",
    });
    decoded = result?.data === t.url ? "Decoded" : "Unreadable";
    const bytes = new Set(
      [...hits].filter((i) => at.has(i)).map((i) => at.get(i) >> 3),
    );
    damaged = t.blocks.map(
      (_, g) => [...bytes].filter((i) => t.bytes[i].block === g).length,
    );
    $("decodeStatus").textContent = decoded;
    $("decodeStatus").classList.toggle("failed", decoded === "Unreadable");
    $("decodeStatus").title =
      result?.data ?? "The decoder could not recover the original link.";
    captions();
  }
  function group() {
    return damaged.indexOf(Math.max(...damaged));
  }
  function captions() {
    if (step < 0) return;
    $("reset").hidden = step !== 0 || !hits.size;
    $("inside").textContent = hits.size
      ? "Follow the scratch →"
      : "See inside →";
    $("measurement").textContent =
      step === 0
        ? n + " × " + n + " modules"
        : step === 1
          ? "4 × 43 bytes"
          : step === 2
            ? "Block " + (group() + 1) + " / 4"
            : "Lines 609–617";
    $("legend").textContent = [
      "Drag to scratch",
      "Coral = damaged bit",
      "Violet = check bytes",
      "TypeScript · pinned revision",
    ][step];
    $("fact").textContent = [
      hits.size
        ? hits.size +
          " dark squares erased · " +
          (decoded === "Decoded"
            ? "the original link still reads"
            : "the original link could not be read")
        : "Decoded link: nayuki.io/page/qr-code-generator-library",
      damaged.map((v, i) => "B" + (i + 1) + " · " + v).join("   ") +
        " damaged bytes",
      "Block " +
        (group() + 1) +
        ": " +
        damaged[group()] +
        " distinct bytes damaged.",
      "Project Nayuki · MIT license",
    ][step];
  }
  function updateStep(s) {
    if (step === s) return;
    step = s;
    const [line, em, lead, act, title] = copy[s];
    $("headline").replaceChildren(line, document.createElement("br"));
    const e = document.createElement("em");
    e.textContent = em;
    $("headline").append(e);
    $("lead").textContent = lead;
    $("act").replaceChildren(act + " ");
    const arrow = document.createElement("span");
    arrow.textContent = "↗";
    $("act").append(arrow);
    $("stageTitle").textContent = title;
    $("inside").hidden = s !== 0;
    $("reset").hidden = s !== 0 || !hits.size;
    $("reset").disabled = !hits.size;
    for (const el of document.querySelectorAll("[data-stop]"))
      el.setAttribute("aria-current", String(+el.dataset.stop === s));
    if (!reduced.matches)
      $("copy").animate(
        [
          { opacity: 0.3, transform: "translateY(7px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 230 },
      );
    captions();
  }
  function metrics() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight,
      unit = Math.min(w * 0.72, h * 0.69) / n;
    return { w, h, unit, cx: w / 2, cy: h / 2 };
  }
  function paint() {
    frame = 0;
    if (!canvas.clientWidth) return;
    const now = performance.now();
    if (!intro) intro = now;
    const dt = stamp ? Math.min(55, now - stamp) : 16;
    stamp = now;
    depth = reduced.matches
      ? target
      : mix(depth, target, 1 - Math.exp(-dt / 88));
    if (Math.abs(target - depth) < 0.003) depth = target;
    const { w, h, unit: u, cx, cy } = metrics(),
      dpr = Math.min(devicePixelRatio, 2);
    if (
      canvas.width !== Math.round(w * dpr) ||
      canvas.height !== Math.round(h * dpr)
    ) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const opening =
      reduced.matches || target !== 0
        ? 0
        : 1 - ease(clamp((now - intro) / 1150, 0, 1));
    const spread = Math.max(opening, ease(clamp(depth, 0, 1))),
      detail = ease(clamp(depth - 1, 0, 1)),
      src = ease(clamp(depth - 2, 0, 1));
    const arrive = reduced.matches ? 1 : ease(clamp((now - intro) / 960, 0, 1));
    const side = (n + 6) * u;
    ctx.globalAlpha = (1 - spread) * (1 - src);
    ctx.fillStyle = paper;
    ctx.shadowColor = "#53437540";
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 6;
    ctx.fillRect(cx - side / 2, cy - side / 2, side, side);
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = "#77629f";
    ctx.lineWidth = 1;
    for (const sx of [-1, 1])
      for (const sy of [-1, 1]) {
        const x = cx + sx * (side / 2 + 5),
          y = cy + sy * (side / 2 + 5);
        ctx.beginPath();
        ctx.moveTo(x - 9 * sx, y);
        ctx.lineTo(x, y);
        ctx.lineTo(x, y - 9 * sy);
        ctx.stroke();
      }
    const g = group(),
      gridW = Math.min(w * 0.79, 520),
      rowH = Math.min(h * 0.18, 76),
      cell = gridW / 43;
    for (let i = 0; i < bits.length; i++) {
      const x = i % n,
        y = Math.floor(i / n),
        bi = at.get(i),
        drawable = bits[i] || bi !== undefined;
      if (!drawable) continue;
      let px = cx + (x - (n - 1) / 2) * u,
        py = cy + (y - (n - 1) / 2) * u,
        sw = u + 0.14,
        sh = sw;
      let alpha = bits[i] ? 1 : 0,
        color = ink;
      if (bi !== undefined) {
        const index = bi >> 3,
          b = t.bytes[index],
          col = byteIndex[index],
          bit = bi % 8;
        const ax = cx - gridW / 2 + (col + 0.5) * cell,
          ay = cy + (b.block - 1.5) * rowH + (bit - 3.5) * rowH * 0.065;
        const colored = hits.has(i) ? erased : b.check ? purple[b.block] : ink;
        const locX =
          cx +
          ((col % 11) - 5) * Math.min(w * 0.068, 37) +
          ((bit % 4) - 1.5) * Math.min(w * 0.014, 7);
        const locY =
          cy +
          (Math.floor(col / 11) - 1.5) * Math.min(h * 0.15, 49) +
          (Math.floor(bit / 4) - 0.5) * Math.min(w * 0.014, 7);
        px = mix(mix(px, ax, spread), locX, detail);
        py = mix(mix(py, ay, spread), locY, detail);
        sw = mix(mix(sw, cell * 0.82, spread), Math.min(w * 0.012, 6), detail);
        sh = mix(mix(sh, rowH * 0.052, spread), Math.min(w * 0.012, 6), detail);
        // The woven view keeps each on-paper module (including its mask) identifiable.
        alpha =
          mix(alpha, bits[i] ? 1 : 0.16, spread) *
          (b.block === g ? 1 : 1 - detail);
        if (spread > 0.06) color = colored;
      } else alpha *= 1 - spread;
      if (hits.has(i)) {
        color = spread < 0.06 ? "#f4d9c7" : erased;
        alpha = Math.max(alpha, 1 - spread);
      }
      if (!alpha) continue;
      const delay = (1 - arrive) * Math.sin((x + y) * 0.21);
      px += delay * u * 4;
      py -= (1 - arrive) * (y + 5) * u * 0.55;
      ctx.globalAlpha = alpha * (1 - src) * arrive;
      ctx.fillStyle = color;
      ctx.fillRect(px - sw / 2, py - sh / 2, sw, sh);
    }
    ctx.font = "11px ui-monospace,monospace";
    ctx.textAlign = "left";
    ctx.fillStyle = ink;
    ctx.globalAlpha = spread * (1 - detail);
    t.blocks.forEach((_, i) =>
      ctx.fillText(
        "B" + (i + 1),
        cx - gridW / 2,
        cy + (i - 1.5) * rowH - rowH * 0.31,
      ),
    );
    if (brush && target === 0) {
      ctx.globalAlpha = 1;
      ctx.strokeStyle = erased;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(brush.x, brush.y, u * 2.15, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    $("sourcePanel").hidden = src < 0.02;
    $("sourcePanel").style.opacity = String(src);
    $("sourcePanel").style.transform = "translateY(" + (1 - src) * 16 + "px)";
    if (depth !== target || arrive < 1 || opening > 0) schedule();
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(paint);
  }
  function go(v) {
    target = clamp(Number(v) || 0, 0, 3);
    $("zoom").value = Math.round(target * 100);
    updateStep(Math.round(target));
    schedule();
    onChange();
  }
  function mark(x, y, r = 2.15) {
    for (
      let j = Math.max(0, Math.floor(y - r));
      j <= Math.min(n - 1, y + r);
      j++
    )
      for (
        let i = Math.max(0, Math.floor(x - r));
        i <= Math.min(n - 1, x + r);
        i++
      ) {
        const k = j * n + i;
        if (bits[k] && (i - x) ** 2 + (j - y) ** 2 <= r * r) hits.add(k);
      }
  }
  function scratch(e) {
    const rect = canvas.getBoundingClientRect(),
      { cx, cy, unit } = metrics();
    brush = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    if (dragLast !== null) {
      const x = (brush.x - cx) / unit + (n - 1) / 2,
        y = (brush.y - cy) / unit + (n - 1) / 2;
      const last = dragLast === true ? [x, y] : dragLast,
        steps = Math.max(1, Math.ceil(Math.hypot(x - last[0], y - last[1])));
      for (let j = 1; j <= steps; j++)
        mark(mix(last[0], x, j / steps), mix(last[1], y, j / steps));
      dragLast = [x, y];
      decode();
      $("reset").disabled = !hits.size;
    }
    schedule();
  }
  canvas.onpointerdown = (e) => {
    if (target > 0.05) return;
    canvas.setPointerCapture(e.pointerId);
    dragLast = true;
    scratch(e);
  };
  canvas.onpointermove = (e) => {
    if (target < 0.05) scratch(e);
  };
  canvas.onpointerup = canvas.onpointercancel = () => {
    dragLast = null;
    onChange();
  };
  canvas.onpointerleave = () => {
    brush = null;
    schedule();
  };
  $("act").onclick = () => {
    if (step !== 0) {
      go((step + 1) % 4);
      return;
    }
    // Advance the scratch across the paper, then widen it on subsequent passes.
    const dark = bits.reduce((s, v) => s + v, 0);
    if (hits.size === dark) return;
    const clear = bits
      .map((v, i) => (v && !hits.has(i) ? i : -1))
      .filter((i) => i >= 0);
    const seed = hits.size
      ? clear[Math.floor(clear.length * 0.44)]
      : Math.floor(n * 0.46) * n + Math.floor(n * 0.37);
    const x = seed % n,
      y = Math.floor(seed / n),
      r = hits.size ? 3.2 : 1.8;
    for (let k = -6; k <= 6; k += 0.4) mark(x + k, y + k * 0.55, r);
    decode();
    $("reset").disabled = false;
    schedule();
    onChange();
  };
  $("reset").onclick = () => {
    hits.clear();
    decode();
    $("reset").disabled = true;
    schedule();
    onChange();
  };
  $("inside").onclick = () => go(1);
  $("zoom").oninput = (e) => go(+e.target.value / 100);
  document
    .querySelectorAll("[data-stop]")
    .forEach((b) => (b.onclick = () => go(+b.dataset.stop)));
  window.addEventListener("keydown", (e) => {
    if (
      $("lab").hidden ||
      $("picker").open ||
      e.target.matches("input,textarea") ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey
    )
      return;
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      go(Math.round(target) + (e.key === "ArrowRight" ? 1 : -1));
    }
  });
  const excerpt = t.excerpts.at(-1);
  excerpt.lines.forEach((line, i) => {
    const no = document.createElement("span");
    no.className = "lineNo";
    no.textContent = String(i + excerpt.start) + "  ";
    $("excerpt").append(no, line + "\n");
  });
  const file = "https://github.com/" + t.repo + "/blob/" + t.rev + "/" + t.path;
  $("sourceLink").href = file + "#L609-L617";
  $("repoLink").href = "https://github.com/" + t.repo;
  function save() {
    const params = new URLSearchParams({
      depth: String(Math.round(target * 100)),
    });
    if (hits.size) {
      const bytes = new Uint8Array(Math.ceil(bits.length / 8));
      hits.forEach((i) => (bytes[i >> 3] |= 1 << i % 8));
      params.set(
        "scratch",
        btoa(String.fromCharCode(...bytes))
          .replaceAll("+", "-")
          .replaceAll("/", "_")
          .replace(/=+$/, ""),
      );
    }
    return params;
  }
  function restore(params) {
    hits.clear();
    try {
      const payload = params.get("scratch") ?? "";
      if (payload.length <= 300) {
        const raw = payload
          ? Uint8Array.from(
              atob(payload.replaceAll("-", "+").replaceAll("_", "/")),
              (c) => c.charCodeAt(0),
            )
          : encoder;
        bits.forEach((v, i) => {
          if (v && raw[i >> 3] & (1 << i % 8)) hits.add(i);
        });
      }
    } catch {}
    decode();
    go(Number(params.get("depth")) / 100);
    $("reset").disabled = !hits.size;
    schedule();
  }
  new ResizeObserver(schedule).observe(canvas);
  return { save, restore, refresh: schedule };
}

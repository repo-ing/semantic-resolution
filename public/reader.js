import { preparePreview } from "./lens.js";
let preview,
  cache = new Map();
const offline = globalThis.offlineDocument;
const shelf = () => {
  try {
    return JSON.parse(localStorage.getItem("resolution-shelf") || "[]");
  } catch {
    return [];
  }
};
const el = (id) => document.getElementById(id);
let doc,
  rows = [],
  anchor = 0,
  active,
  version = 0,
  timer,
  verbatim = false;
const positions = () =>
  [...el("reading").querySelectorAll(".token")].reduce((map, t) => {
    const key = t.dataset.key;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(t.getBoundingClientRect());
    return map;
  }, new Map());
function nearest() {
  const direct = rows.findIndex((r) =>
    r.claims.some((c) =>
      c.evidence.some((b) => anchor >= b.start && anchor < b.end),
    ),
  );
  if (direct >= 0) return direct;
  const i = rows.findIndex((r) => doc.blocks[r.last - 1].end > anchor);
  return i < 0 ? rows.length - 1 : i;
}
function highlight(scroll) {
  const i = nearest();
  const selected = verbatim
    ? [...el("reading").children].find(
        (b) => anchor >= +b.dataset.start && anchor < +b.dataset.end,
      )
    : el("reading").children[i];
  for (const row of el("reading").children)
    row.classList.toggle("active", row === selected);
  const blocks = el("source").querySelectorAll(".passage");
  for (const b of blocks)
    b.classList.toggle(
      "active",
      anchor >= +b.dataset.start && anchor < +b.dataset.end,
    );
  if (scroll && selected)
    el("reading").scrollTop +=
      selected.getBoundingClientRect().top -
      el("reading").getBoundingClientRect().top;
}
function pick(b, goSource) {
  anchor = b.start;
  el("position").value = doc.blocks.findIndex((x) => x.start === b.start);
  highlight(!goSource);
  if (goSource) {
    const node = el("source").querySelector('[data-start="' + anchor + '"]');
    if (node)
      el("source").scrollTop +=
        node.getBoundingClientRect().top -
        el("source").getBoundingClientRect().top;
  }
}
function appendTokens(parent, text, start) {
  for (const word of text.split(/(\s+)/u)) {
    if (!word.trim()) {
      parent.append(word);
      continue;
    }
    const token = document.createElement("span");
    token.className = "token";
    token.textContent = word;
    token.dataset.key = start + "|" + word.toLowerCase();
    parent.append(token);
  }
}
function sourceView(pane = el("source")) {
  const bytes = new TextEncoder().encode(doc.source),
    decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  pane.replaceChildren();
  let pos = 0;
  for (const b of doc.blocks) {
    pane.append(decoder.decode(bytes.slice(pos, b.start)));
    const span = document.createElement("span");
    span.className = "passage";
    span.tabIndex = 0;
    Object.assign(span.dataset, { start: b.start, end: b.end });
    const text = decoder.decode(bytes.slice(b.start, b.end));
    if (pane === el("reading") && doc.source.length < 100000)
      appendTokens(span, text, b.start);
    else span.textContent = text;
    span.onclick = () => pick(b, pane === el("reading"));
    span.onkeydown = (e) => {
      if (e.key === "Enter") pick(b, pane === el("reading"));
    };
    pane.append(span);
    pos = b.end;
  }
  pane.append(decoder.decode(bytes.slice(pos)));
}
function draw() {
  const pane = el("reading"),
    old = positions();
  pane.replaceChildren();
  if (verbatim) {
    sourceView(pane);
  } else
    for (const row of rows) {
      const group = document.createElement("div");
      for (const c of row.claims) {
        const claim = document.createElement("span");
        claim.className = "claim";
        appendTokens(claim, c.text, c.evidence[0].start);
        claim.onclick = () => pick(c.evidence[0], true);
        const refs = document.createElement("span");
        refs.className = "refs";
        refs.append(c.status === "excerpt" ? "Excerpt " : "Unreviewed ");
        for (const b of c.evidence) {
          const a = document.createElement("button");
          a.textContent =
            "§" + (1 + doc.blocks.findIndex((x) => x.start === b.start));
          a.title =
            el("source").querySelector('[data-start="' + b.start + '"]')
              ?.textContent || "";
          const section = doc.attachment?.locations.find(
            (section) => b.start >= section.start && b.start < section.end,
          );
          if (section) a.title = section.label + " · " + a.title;
          a.onclick = (e) => {
            e.stopPropagation();
            pick(b, true);
          };
          refs.append(a);
        }
        claim.append(refs);
        group.append(claim);
      }
      pane.append(group);
    }
  highlight(true);
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
    for (const t of pane.querySelectorAll(".token")) {
      const from = old.get(t.dataset.key)?.shift(),
        to = t.getBoundingClientRect();
      if (from)
        t.animate(
          [
            {
              transform:
                "translate(" +
                (from.x - to.x) +
                "px," +
                (from.y - to.y) +
                "px)",
            },
            { transform: "none" },
          ],
          { duration: 180, easing: "ease-out" },
        );
    }
}
async function post(path, data, signal) {
  const r = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(data),
    signal,
  });
  if (!r.ok) throw new Error((await r.json()).message ?? r.statusText);
  return r;
}
function cancel() {
  clearTimeout(timer);
  version++;
  active?.abort();
}
async function read() {
  cancel();
  const turn = version;
  const budget = Number(el("budget").value);
  if (cache.has(budget) || budget >= Number(el("budget").max) || offline) {
    verbatim = budget >= Number(el("budget").max);
    rows = cache.get(budget) ?? preview(budget);
    draw();
    el("status").textContent = verbatim
      ? "Original source"
      : cache.has(budget)
        ? "Saved reading"
        : "Extractive preview";
    return;
  }
  active = new AbortController();
  try {
    const r = await post(
      "/read",
      { id: doc.id, words: Number(el("budget").value) },
      active.signal,
    );
    let buffer = "";
    for await (const chunk of r.body.pipeThrough(new TextDecoderStream())) {
      if (turn !== version) return;
      buffer += chunk;
      let split;
      while ((split = buffer.indexOf("\n")) >= 0) {
        const e = JSON.parse(buffer.slice(0, split));
        buffer = buffer.slice(split + 1);
        if (e.type === "preview") {
          rows = e.rows;
          verbatim = e.verbatim;
          draw();
          el("status").textContent = verbatim
            ? "Original source"
            : "Extractive preview · generating";
        }
        if (e.type === "tile") {
          rows[e.index] = e.row;
          draw();
        }
        if (e.type === "done") {
          cache.set(budget, rows);
          if (cache.size > 32) cache.delete(cache.keys().next().value);
        }
        if (e.type === "done")
          el("status").textContent = verbatim
            ? "Original source"
            : "Select a citation to inspect its evidence";
        if (e.type === "error") throw Error(e.message);
      }
    }
  } catch (e) {
    if (turn === version) el("status").textContent = e.message;
  }
}
async function openDoc(getDocument) {
  cancel();
  const turn = version;
  try {
    const next = await getDocument();
    if (turn !== version) return;
    doc = next;
    preview = preparePreview(doc);
    cache = new Map(offline?.levels ?? []);
    el("position").max = Math.max(0, doc.blocks.length - 1);
    el("position").value = 0;
    el("original").hidden = !doc.attachment || Boolean(offline);
    if (doc.attachment) {
      el("original").href = "/original/" + doc.attachment.hash;
      el("original").download = doc.attachment.name;
    }
    if (!offline) {
      const list = [
        {
          id: doc.id,
          name:
            doc.attachment?.name ||
            doc.source.trim().slice(0, 60) ||
            "Untitled",
          attachment: doc.attachment,
        },
        ...shelf().filter((s) => s.id !== doc.id),
      ].slice(0, 30);
      try {
        localStorage.setItem("resolution-shelf", JSON.stringify(list));
      } catch {}
      showShelf();
    }
    anchor = doc.blocks[0]?.start ?? 0;
    sourceView();
    el("budget").max = Math.max(
      1,
      [...el("source").children].reduce(
        (n, b) => n + (b.textContent.match(/\S+/gu)?.length ?? 0),
        0,
      ),
    );
    el("budget").value = el("budget").max;
    el("count").textContent = el("budget").value + " words";
    el("desk").hidden = false;
    el("error").textContent = "";
    await read();
  } catch (e) {
    if (turn === version) el("error").textContent = e.message;
  }
}
el("budget").oninput = () => {
  cancel();
  el("count").textContent = el("budget").value + " words";
  const budget = Number(el("budget").value);
  if (cache.has(budget) || budget >= +el("budget").max || offline) {
    void read();
    return;
  }
  verbatim = false;
  rows = preview(budget);
  draw();
  el("status").textContent = "Extractive preview · generating";
  timer = setTimeout(read, 70);
};
el("stop").onclick = () => {
  cancel();
  el("status").textContent = "Generation stopped";
};

// Remember the passage at the top when the reader scrolls either pane by hand.
for (const pane of [el("reading"), el("source")]) {
  let manual = false;
  for (const event of ["wheel", "touchmove", "pointerdown", "keydown"])
    pane.addEventListener(
      event,
      () => {
        manual = true;
      },
      { passive: true },
    );
  pane.addEventListener("scroll", () => {
    if (!manual) return;
    const edge = pane.getBoundingClientRect().top;
    const nodes = [...pane.children];
    const i = nodes.findIndex(
      (n) => n.getBoundingClientRect().bottom > edge + 1,
    );
    if (i >= 0)
      anchor =
        nodes[i].dataset.start !== undefined
          ? +nodes[i].dataset.start
          : (rows[i]?.claims[0].evidence[0].start ?? anchor);
    highlight(false);
  });
  pane.addEventListener("scrollend", () => {
    manual = false;
  });
}

function showShelf() {
  const list = el("recent");
  list.replaceChildren(new Option("Choose a document", ""));
  for (const d of shelf()) list.add(new Option(d.name, d.id));
}
el("importer").onsubmit = (e) => {
  e.preventDefault();
  void openDoc(async () =>
    (await post("/import", { source: el("input").value })).json(),
  );
};
el("file").onchange = () => {
  const file = el("file").files[0];
  if (file)
    void openDoc(async () => {
      const r = await fetch("/file", {
        method: "POST",
        body: file,
        headers: {
          "content-type": "application/octet-stream",
          "x-file-name": encodeURIComponent(file.name),
        },
      });
      const data = await r.json();
      if (!r.ok) throw Error(data.message);
      return data;
    });
  el("file").value = "";
};
el("linkForm").onsubmit = (e) => {
  e.preventDefault();
  void openDoc(async () =>
    (await post("/url", { url: el("url").value })).json(),
  );
};
el("recent").onchange = () => {
  const saved = shelf().find((s) => s.id === el("recent").value);
  if (saved)
    void openDoc(async () => ({
      ...(await (await post("/document", { id: saved.id })).json()),
      attachment: saved.attachment,
    }));
};
function setSize(value) {
  el("budget").value = value;
  el("budget").dispatchEvent(new Event("input"));
}
for (const button of document.querySelectorAll("[data-size]"))
  button.onclick = () =>
    setSize(
      button.dataset.size === "full" ? el("budget").max : button.dataset.size,
    );
el("position").oninput = () => {
  const b = doc.blocks[+el("position").value];
  if (b) {
    pick(b, true);
    highlight(true);
  }
};
el("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(
      verbatim
        ? doc.source
        : rows.flatMap((r) => r.claims.map((c) => c.text)).join("\n"),
    );
    el("status").textContent = "Copied reading";
  } catch {
    el("status").textContent = "Clipboard unavailable";
  }
};
document.addEventListener("keydown", (e) => {
  if (
    !doc ||
    e.metaKey ||
    e.ctrlKey ||
    e.altKey ||
    e.target.matches("textarea,input:not([type=range]),select")
  )
    return;
  const sizes = {
    1: 20,
    2: 80,
    3: el("budget").max,
    "+": Math.ceil(+el("budget").value * 1.25) + 1,
    "-": Math.max(1, Math.floor(+el("budget").value / 1.25)),
  };
  if (e.key in sizes) {
    e.preventDefault();
    setSize(sizes[e.key]);
  }
  if (e.key === "Escape") el("stop").click();
});
el("reading").addEventListener(
  "wheel",
  (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      setSize(
        Math.max(
          1,
          Math.round(+el("budget").value * (e.deltaY < 0 ? 1.15 : 0.85)),
        ),
      );
    }
  },
  { passive: false },
);
el("export").onclick = async () => {
  try {
    const [html, css, lens, reader] = await Promise.all(
      ["/", "/style.css", "/lens.js", "/reader.js"].map(async (path) =>
        (await fetch(path)).text(),
      ),
    );
    const payload = JSON.stringify({ doc, levels: [...cache] }).replaceAll(
      "<",
      "\\u003c",
    );
    const code =
      lens.replace(/^export /gm, "") +
      "\n" +
      reader.replace(/^import [^;]+;/m, "");
    const output = html
      .replace(
        /<link[^>]*href="\/style.css"[^>]*>/,
        "<style>" + css + "</style>",
      )
      .replace(
        /<script type="module" src="\/reader.js"><\/script>/,
        () =>
          "<script>globalThis.offlineDocument=" +
          payload +
          "<" +
          "/script><script type='module'>" +
          code.replace(/<\/script/gi, "<\\/script") +
          "<" +
          "/script>",
      );
    const url = URL.createObjectURL(new Blob([output], { type: "text/html" })),
      a = document.createElement("a");
    a.href = url;
    a.download = "resolution-reader.html";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (e) {
    el("error").textContent = e.message;
  }
};
if (offline) {
  el("importer").hidden = true;
  document.querySelector(".imports").hidden = true;
  el("export").hidden = true;
  void openDoc(async () => offline.doc);
} else showShelf();
let pinch;
const pane = el("reading");
const distance = (touches) =>
  Math.hypot(
    touches[0].clientX - touches[1].clientX,
    touches[0].clientY - touches[1].clientY,
  );
pane.addEventListener(
  "touchstart",
  (e) => {
    if (e.touches.length === 2)
      pinch = {
        distance: distance(e.touches),
        budget: Number(el("budget").value),
      };
  },
  { passive: true },
);
pane.addEventListener(
  "touchmove",
  (e) => {
    if (pinch && e.touches.length === 2 && pinch.distance > 0) {
      e.preventDefault();
      setSize(
        Math.max(
          1,
          Math.round((pinch.budget * distance(e.touches)) / pinch.distance),
        ),
      );
    }
  },
  { passive: false },
);
pane.addEventListener("touchend", () => {
  pinch = undefined;
});
pane.addEventListener("touchcancel", () => {
  pinch = undefined;
});

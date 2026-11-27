import { mountLab } from "./lab.js";

const $ = (id) => document.getElementById(id);
const params = () => new URLSearchParams(location.hash.slice(1));
let lab,
  mode = "lab",
  project = null,
  path = "",
  line = 0,
  request,
  renderRequest = 0,
  loading = false,
  toastTimer;
function notify(message) {
  $("toast").textContent = message;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").textContent = ""), 2600);
}
function linkState() {
  if (mode === "lab") return lab?.save() ?? new URLSearchParams();
  const q = new URLSearchParams({ repo: project.slug, rev: project.rev });
  if (path) q.set("path", path);
  if (line) q.set("line", line);
  return q;
}
function sync() {
  if (loading || (!project && mode !== "lab")) return;
  history.replaceState(null, "", "#" + linkState());
}
function show(modeName) {
  mode = modeName;
  $("lab").hidden = mode !== "lab";
  $("explorer").hidden = mode === "lab";
  $("footTitle").textContent =
    mode === "lab" ? "Nayuki’s QR Code generator" : project.slug;
  const rev =
    mode === "lab" ? "9a217d443937f60cc56c1458c39a211d7f2d3af5" : project.rev;
  const slug = mode === "lab" ? "nayuki/QR-Code-generator" : project.slug;
  $("revision").href = "https://github.com/" + slug + "/commit/" + rev;
  $("revision").textContent = rev.slice(0, 7) + " ↗";
  if (mode === "lab") lab?.refresh();
}
function normalize(input) {
  let str = input.trim();
  if (/^https?:\/\//i.test(str)) {
    const url = new URL(str);
    if (url.hostname.toLowerCase() !== "github.com")
      throw Error("Enter a github.com repository.");
    str = url.pathname;
  }
  str = str.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  if (
    !/^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/i.test(str) ||
    str.split("/").some((part) => part === "." || part === "..")
  )
    throw Error("Enter a repository as owner/name or its GitHub URL.");
  return str;
}
async function github(url, signal) {
  const r = await fetch("https://api.github.com/" + url, {
    signal,
    credentials: "omit",
  });
  if (!r.ok)
    throw Error(
      r.status === 404
        ? "Public repository or revision not found."
        : r.status === 403 || r.status === 429
          ? "GitHub limited requests from this connection. Try again later or open the QR experiment."
          : "GitHub returned HTTP " + r.status,
    );
  return r.json();
}
function pathURL(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}
async function open(slug, rev, p = "", l = 0) {
  request?.abort();
  const ctl = new AbortController();
  request = ctl;
  $("formMsg").textContent = "Reading repository…";
  $("explorerMsg").textContent = "";
  try {
    const info = await github("repos/" + slug, ctl.signal);
    if (rev && !/^[a-f0-9]{40}$/i.test(rev)) throw Error("Invalid revision.");
    const commit = await github(
      "repos/" +
        slug +
        "/commits/" +
        encodeURIComponent(rev || info.default_branch),
      ctl.signal,
    );
    const tree = await github(
      "repos/" + slug + "/git/trees/" + commit.commit.tree.sha + "?recursive=1",
      ctl.signal,
    );
    ctl.signal.throwIfAborted();
    const entries = new Map(tree.tree.map((e) => [e.path, e])),
      children = new Map(),
      sizes = new Map();
    for (const e of tree.tree) {
      if (e.type !== "blob") continue;
      let key = e.path;
      while (key) {
        sizes.set(key, (sizes.get(key) || 0) + (e.size || 0));
        const i = key.lastIndexOf("/");
        if (i < 0) break;
        key = key.slice(0, i);
      }
    }
    for (const e of tree.tree) {
      const i = e.path.lastIndexOf("/"),
        parent = e.path.slice(0, i < 0 ? 0 : i);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(e);
    }
    project = {
      slug: info.full_name,
      rev: commit.sha,
      info,
      tree,
      entries,
      children,
      sizes,
      files: new Map(),
    };
    $("projectName").textContent = info.name;
    $("projectDescription").textContent =
      info.description || "Explore the directories and files at this revision.";
    if ($("picker").open) $("picker").close();
    $("formMsg").textContent = "";
    show("repo");
    await visit(entries.has(p) ? p : "", l);
  } catch (e) {
    if (ctl.signal.aborted) return;
    $("formMsg").textContent = e.message;
    if (!$("picker").open) $("picker").showModal();
  }
}
function btn(text, action) {
  const b = document.createElement("button");
  b.textContent = text;
  b.onclick = action;
  return b;
}
function addCrumb() {
  $("crumb").replaceChildren(btn(project.info.name, () => visit("")));
  let partial = "";
  for (const part of path.split("/").filter(Boolean)) {
    partial += (partial ? "/" : "") + part;
    const p = partial;
    $("crumb").append(
      " / ",
      btn(part, () => visit(p)),
    );
  }
}
// Binary area partition of the twelve largest children; all entries stay in the list.
function drawMap(entries, origin) {
  const map = $("treeMap"),
    colors = ["#b9a4f5", "#e8bfa9", "#b7cbbc", "#d3c5e8", "#e5d49b", "#b0c8d7"];
  const items = entries
    .map((e) => ({ e, size: project.sizes.get(e.path) || 0 }))
    .sort((a, b) => b.size - a.size)
    .filter((x) => x.size > 0)
    .slice(0, 12);
  function place(items, x, y, w, h) {
    if (!items.length) return;
    if (items.length === 1) {
      const { e, size } = items[0],
        name = e.path.split("/").pop(),
        tile = btn("", () => visit(e.path, 0, tile.getBoundingClientRect()));
      tile.className = "tile";
      tile.setAttribute("aria-label", name + ", " + size + " source bytes");
      tile.title = e.path + " · " + size.toLocaleString() + " bytes";
      Object.assign(tile.style, {
        left: x + "%",
        top: y + "%",
        width: w + "%",
        height: h + "%",
        background: colors[map.children.length % colors.length],
      });
      const title = document.createElement("strong");
      title.textContent = name + (e.type === "tree" ? "/" : "");
      const label = document.createElement("small");
      label.textContent =
        Intl.NumberFormat("en", {
          notation: "compact",
          maximumFractionDigits: 1,
        }).format(size) + " B";
      tile.append(title, label);
      map.append(tile);
      return;
    }
    const total = items.reduce((n, i) => n + i.size, 0);
    let count = 1,
      sum = items[0].size;
    while (
      count < items.length - 1 &&
      Math.abs(total / 2 - sum - items[count].size) < Math.abs(total / 2 - sum)
    )
      sum += items[count++].size;
    const frac = sum / total,
      wide = w * map.clientWidth >= h * map.clientHeight;
    if (wide) {
      place(items.slice(0, count), x, y, w * frac, h);
      place(items.slice(count), x + w * frac, y, w * (1 - frac), h);
    } else {
      place(items.slice(0, count), x, y, w, h * frac);
      place(items.slice(count), x, y + h * frac, w, h * (1 - frac));
    }
  }
  // Give an empty map dimensions before using its aspect ratio.
  map.style.display = items.length ? "block" : "";
  place(items, 0, 0, 100, 100);
  if (origin && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const rect = map.getBoundingClientRect();
    if (rect.width && rect.height)
      map.animate(
        [
          {
            transformOrigin: "0 0",
            transform:
              "translate(" +
              (origin.x - rect.x) +
              "px," +
              (origin.y - rect.y) +
              "px) scale(" +
              origin.width / rect.width +
              "," +
              origin.height / rect.height +
              ")",
          },
          { transformOrigin: "0 0", transform: "none" },
        ],
        { duration: 380, easing: "cubic-bezier(.22,.8,.24,1)" },
      );
  }
}
async function visit(p, l = 0, origin = null) {
  const turn = ++renderRequest;
  path = p;
  line = Math.max(0, parseInt(l) || 0);
  addCrumb();
  sync();
  $("treeMap").replaceChildren();
  $("treeMap").style.display = "";
  $("fileList").replaceChildren();
  $("fileCode").replaceChildren();
  $("fileView").hidden = true;
  $("explorerMsg").textContent = project.tree.truncated
    ? "GitHub returned a partial tree for this repository."
    : "";
  const entry = project.entries.get(p);
  if (!entry || entry.type === "tree") {
    const all = [...(project.children.get(p) ?? [])].sort(
      (a, b) =>
        Number(b.type === "tree") - Number(a.type === "tree") ||
        a.path.localeCompare(b.path),
    );
    $("listHead").textContent =
      (p || "Repository structure") +
      " · " +
      all.length +
      " entries · map sized by file bytes";
    drawMap(all, origin);
    let limit = 0;
    const more = btn("Show more entries", next);
    function next() {
      more.remove();
      for (const e of all.slice(limit, limit + 100)) {
        const name = e.path.split("/").pop(),
          folder = e.type === "tree";
        const item = btn(
          (folder ? "▸  " : "   ") + name + (folder ? " /" : ""),
          () => visit(e.path),
        );
        item.title = folder
          ? (project.children.get(e.path)?.length ?? 0) + " entries"
          : e.path;
        $("fileList").append(item);
      }
      limit += 100;
      if (limit < all.length) $("fileList").append(more);
    }
    next();
  } else {
    const url =
      "https://github.com/" +
      project.slug +
      "/blob/" +
      project.rev +
      "/" +
      pathURL(p);
    $("fileLink").href = url;
    $("fileView").hidden = false;
    $("listHead").textContent = p;
    if (entry.type !== "blob" || entry.size > 240000) {
      $("explorerMsg").textContent =
        "Open this large file or submodule on GitHub.";
      return;
    }
    try {
      let text = project.files.get(p);
      if (text === undefined) {
        const blob = await github(
          "repos/" + project.slug + "/git/blobs/" + entry.sha,
          request.signal,
        );
        if (turn !== renderRequest) return;
        const bytes = Uint8Array.from(
          atob(blob.content.replace(/\s/g, "")),
          (c) => c.charCodeAt(0),
        );
        if (bytes.includes(0))
          throw Error("Binary file. View the original on GitHub.");
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (project.files.size >= 8)
          project.files.delete(project.files.keys().next().value);
        project.files.set(p, text);
      }
      if (turn !== renderRequest) return;
      const lines = text.split("\n");
      line = Math.min(line, lines.length);
      sync();
      const symbols = [];
      lines.forEach((s, i) => {
        const m = s.match(
          /^\s*(?:(?:pub|export|default|async|static|public|private|protected)\s+)*(?:class|function|def|fn|func|interface|struct|enum)\s+([\w$]+)/,
        );
        if (m) symbols.push([i + 1, m[1]]);
      });
      $("listHead").textContent = p + " · " + lines.length + " lines";
      if (symbols.length) {
        const select = document.createElement("select");
        select.setAttribute("aria-label", "Jump to a declaration");
        select.append(new Option("Jump to a declaration", ""));
        for (const [n, name] of symbols)
          select.append(new Option(name + " · L" + n, String(n)));
        select.onchange = () => selectLine(+select.value);
        $("listHead").append("  ", select);
      }
      const code = $("fileCode");
      const chunk = 180;
      function selectLine(n) {
        line = clampLine(n);
        sync();
        $("fileLink").href = url + "#L" + line;
        code.replaceChildren();
        const first = Math.floor((line - 1) / chunk) * chunk,
          last = Math.min(lines.length, first + chunk);
        if (first)
          code.append(btn("↑ Previous lines", () => selectLine(first)));
        for (let i = first; i < last; i++) {
          const row = document.createElement("div");
          if (i + 1 === line) row.className = "active";
          const num = btn(String(i + 1).padStart(4) + "  ", () =>
            selectLine(i + 1),
          );
          num.setAttribute("aria-label", "Select line " + (i + 1));
          row.append(num, lines[i]);
          code.append(row);
        }
        if (last < lines.length)
          code.append(btn("↓ Next lines", () => selectLine(last + 1)));
        const active = code.querySelector(".active");
        if (active)
          $("fileView").scrollTop +=
            active.getBoundingClientRect().top -
            $("fileView").getBoundingClientRect().top -
            55;
      }
      function clampLine(n) {
        return Math.max(1, Math.min(n || 1, lines.length));
      }
      selectLine(line);
    } catch (e) {
      if (turn === renderRequest) $("explorerMsg").textContent = e.message;
    }
  }
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
    $("fileList").parentNode.animate(
      [
        { opacity: 0.45, transform: "translateY(8px)" },
        { opacity: 1, transform: "translateY(0)" },
      ],
      { duration: 220 },
    );
}
document.querySelectorAll(".openRepo").forEach(
  (b) =>
    (b.onclick = () => {
      $("formMsg").textContent = "";
      $("picker").showModal();
      $("repoInput").focus();
    }),
);
document.querySelector(".close").onclick = () => $("picker").close();
$("picker").addEventListener("close", () => {
  if ($("formMsg").textContent === "Reading repository…") request?.abort();
});
document.querySelectorAll(".backLab").forEach(
  (b) =>
    (b.onclick = () => {
      request?.abort();
      renderRequest++;
      $("picker").close();
      show("lab");
      sync();
    }),
);
$("repoForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await open(normalize($("repoInput").value), "");
  } catch (error) {
    $("formMsg").textContent = error.message;
  }
};
$("share").onclick = async () => {
  const url = new URL(location.href);
  url.hash = linkState().toString();
  try {
    await navigator.clipboard.writeText(url.href);
    notify("Link copied with your current view");
  } catch {
    prompt("Copy this view", url.href);
  }
};
async function restore() {
  const q = params();
  loading = true;
  try {
    if (q.has("repo")) {
      if (mode === "lab") lab.restore(new URLSearchParams());
      await open(
        normalize(q.get("repo")),
        q.get("rev"),
        q.get("path") || "",
        q.get("line"),
      );
    } else {
      request?.abort();
      renderRequest++;
      show("lab");
      lab.restore(q);
    }
  } catch (e) {
    notify(e.message);
  } finally {
    loading = false;
  }
}
try {
  lab = await mountLab(sync);
  await restore();
  window.addEventListener("hashchange", restore);
} catch (e) {
  $("fact").textContent = "The exhibit could not load. Reload to try again.";
  console.error(e);
}

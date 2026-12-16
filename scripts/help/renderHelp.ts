/** The public help pages, made from the markdown in `docs/`. */
import { join } from "node:path";

const DOCS = join(import.meta.dir, "../../docs");
const SITE = "https://celtifier.com/help/";

export interface HelpPage {
  /** Markdown file in `docs/`. */
  readonly source: string;
  /** Folder under `help/`, ending in a slash, or empty for the first page. */
  readonly folder: string;
  readonly label: string;
  readonly description: string;
}

export const HELP_PAGES: readonly HelpPage[] = [
  {
    source: "USER_GUIDE.md",
    folder: "",
    label: "User guide",
    description: "How to design Celtic knots in Celtifier: the tools, the inspector, stamping, 3D and export.",
  },
  {
    source: "KNOTWORK_THEORY.md",
    folder: "theory/",
    label: "Theory",
    description: "Why a mesh with marked edges is a Celtic knot: the graph method, breaklines, Tait graphs and invariants.",
  },
  {
    source: "GLOSSARY.md",
    folder: "glossary/",
    label: "Glossary",
    description: "Every knotwork and knot theory term used in Celtifier.",
  },
  {
    source: "REFERENCES.md",
    folder: "references/",
    label: "References",
    description: "The papers, books and authors on Celtic knotwork that Celtifier builds on.",
  },
];

interface Heading {
  readonly level: string;
  readonly id: string;
  readonly html: string;
}

function findHeadings(html: string): Heading[] {
  return [...html.matchAll(/<h([1-6]) id="([^"]*)">(.*?)<\/h\1>/gs)].map((m) => ({
    level: m[1]!,
    id: m[2]!,
    html: m[3]!,
  }));
}

/** Width and height from the header of a lossless WebP. */
async function webpSize(path: string): Promise<{ width: number; height: number }> {
  const file = Bun.file(path);
  if (!(await file.exists())) {
    throw new Error(`Missing help image ${path}`);
  }
  const header = new DataView(await file.slice(0, 25).arrayBuffer());
  if (header.byteLength < 25 || header.getUint32(12) !== 0x5650384c) {
    throw new Error(`Help image ${path} is not a lossless WebP`);
  }
  const bits = header.getUint32(21, true);
  return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
}

function pageShell(page: HelpPage, title: string, headings: readonly Heading[], body: string): string {
  const up = page.folder === "" ? "./" : "../";
  const nav = HELP_PAGES.map(
    (p) => `<a href="${up}${p.folder}"${p === page ? ' aria-current="page"' : ""}>${p.label}</a>`,
  ).join("\n        ");
  const contents = headings
    .filter((h) => h.level === "2" || h.level === "3")
    .map((h) => `<li class="level-${h.level}"><a href="#${h.id}">${h.html}</a></li>`)
    .join("\n          ");
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="description" content="${page.description}" />
    <title>${title} · Celtifier help</title>
    <link rel="canonical" href="${SITE}${page.folder}" />
    <link rel="icon" type="image/svg+xml" href="${up}icon.svg" />
    <link rel="stylesheet" href="${up}help.css" />
    <script src="${up}help.js"></script>
  </head>
  <body>
    <header class="site-header">
      <a class="brand" href="${up}"><img src="${up}icon.svg" alt="" width="28" height="28" />Celtifier help</a>
      <nav aria-label="Help pages">
        ${nav}
      </nav>
      <a class="open-studio" href="${up}../">Open the studio</a>
    </header>
    <div class="layout">
      <details class="contents" open>
        <summary>On this page</summary>
        <ul>
          ${contents}
        </ul>
      </details>
      <main>
${body}
      </main>
    </div>
  </body>
</html>
`;
}

/** Every file of the help pages, by its path under `help/`. Throws on a broken link or a missing image. */
export async function renderHelp(docsDir: string = DOCS): Promise<Map<string, string | Blob>> {
  const files = new Map<string, string | Blob>();
  for (const asset of ["help.css", "help.js"]) {
    files.set(asset, Bun.file(join(import.meta.dir, asset)));
  }
  files.set("icon.svg", Bun.file(join(import.meta.dir, "../../src/icons/icon.svg")));

  const drafts = await Promise.all(
    HELP_PAGES.map(async (page) => {
      const html = Bun.markdown.html(await Bun.file(join(docsDir, page.source)).text(), { headings: { ids: true } });
      return { page, html, headings: findHeadings(html) };
    }),
  );

  for (const { page, html, headings } of drafts) {
    const up = page.folder === "" ? "./" : "../";

    const resolveLink = (href: string): string => {
      const [path = "", anchor] = href.split("#", 2);
      const target = path === "" ? page.source : path.replace(/^\.\//, "");
      const draft = drafts.find((d) => d.page.source === target);
      if (draft === undefined) {
        throw new Error(`${page.source} links to ${href}, which is not a help page`);
      }
      if (anchor !== undefined && !draft.headings.some((h) => h.id === anchor)) {
        throw new Error(`${page.source} links to ${href}, but there is no such heading`);
      }
      const hash = anchor === undefined ? "" : `#${anchor}`;
      return path === "" ? hash : `${up}${draft.page.folder}${hash}`;
    };

    const body = await new HTMLRewriter()
      .on("a[href]", {
        element(el) {
          const href = el.getAttribute("href")!;
          if (!/^https?:/.test(href)) {
            el.setAttribute("href", resolveLink(href));
          }
        },
      })
      .on("img[src]", {
        async element(el) {
          const path = el.getAttribute("src")!.replace(/^\.\//, "");
          const { width, height } = await webpSize(join(docsDir, path));
          files.set(path, Bun.file(join(docsDir, path)));
          el.setAttribute("src", up + path);
          el.setAttribute("width", String(width));
          el.setAttribute("height", String(height));
          el.setAttribute("loading", "lazy");
        },
      })
      .on("table", {
        element(el) {
          el.before('<div class="table-scroll" tabindex="0">', { html: true });
          el.after("</div>", { html: true });
        },
      })
      .transform(new Response(html))
      .text();

    const title = headings.find((h) => h.level === "1")?.html;
    if (title === undefined) {
      throw new Error(`${page.source} has no title`);
    }
    files.set(`${page.folder}index.html`, pageShell(page, title, headings, body));
  }
  return files;
}
